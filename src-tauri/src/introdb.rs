use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::Semaphore;

const BASE_URL: &str = "https://api.introdb.app";
const MAX_CACHE_ENTRIES: usize = 120;
const SIBLING_CONCURRENCY: usize = 2;
const SIBLING_TIMEOUT_MS: u64 = 4_000;
pub const SIBLING_TOLERANCE_MS: i64 = 3_000;

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DetectedSkipSegments {
    pub recap_start_ms: Option<i64>,
    pub recap_end_ms: Option<i64>,
    pub intro_start_ms: Option<i64>,
    pub intro_end_ms: Option<i64>,
    pub outro_start_ms: Option<i64>,
    pub outro_end_ms: Option<i64>,
    #[serde(default)]
    pub is_fallback_outro: bool,
    #[serde(default)]
    pub no_recap: bool,
    #[serde(default)]
    pub no_intro: bool,
    #[serde(default)]
    pub no_outro: bool,
}

impl DetectedSkipSegments {
    pub fn is_empty(&self) -> bool {
        self.recap_start_ms.is_none()
            && self.intro_start_ms.is_none()
            && self.outro_start_ms.is_none()
    }

    pub fn has_any_info(&self) -> bool {
        !self.is_empty() || self.no_recap || self.no_intro || self.no_outro
    }
}

#[derive(Debug, Deserialize)]
struct IntroDbSegmentDto {
    start_ms: Option<f64>,
    end_ms: Option<f64>,
    start_sec: Option<f64>,
    end_sec: Option<f64>,
}

impl IntroDbSegmentDto {
    fn resolved_start_ms(&self) -> Option<i64> {
        self.start_ms
            .map(|v| v.round() as i64)
            .or_else(|| self.start_sec.map(|v| (v * 1000.0).round() as i64))
    }

    fn resolved_end_ms(&self) -> Option<i64> {
        self.end_ms
            .map(|v| v.round() as i64)
            .or_else(|| self.end_sec.map(|v| (v * 1000.0).round() as i64))
    }
}

#[derive(Debug, Deserialize)]
struct IntroDbResponseDto {
    recap: Option<IntroDbSegmentDto>,
    intro: Option<IntroDbSegmentDto>,
    outro: Option<IntroDbSegmentDto>,
    #[serde(default)]
    no_recap: bool,
    #[serde(default)]
    no_intro: bool,
    #[serde(default)]
    no_outro: bool,
}

struct IntroDbCache {
    episodes: HashMap<String, DetectedSkipSegments>,
    season_intros: HashMap<String, Option<(i64, i64)>>,
}

static CACHE: OnceLock<Mutex<IntroDbCache>> = OnceLock::new();

fn cache() -> &'static Mutex<IntroDbCache> {
    CACHE.get_or_init(|| {
        Mutex::new(IntroDbCache {
            episodes: HashMap::new(),
            season_intros: HashMap::new(),
        })
    })
}

fn introdb_client() -> Client {
    Client::builder()
        .connect_timeout(Duration::from_secs(3))
        .read_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(5))
        .user_agent("QuernWindows")
        .build()
        .expect("IntroDB HTTP client")
}

pub fn parse_introdb_segments(raw_json: &str) -> Option<DetectedSkipSegments> {
    if raw_json.trim().is_empty() {
        return None;
    }
    let dto: IntroDbResponseDto = serde_json::from_str(raw_json).ok()?;

    let valid_pair = |seg: &Option<IntroDbSegmentDto>| -> Option<(i64, i64)> {
        let s = seg.as_ref()?;
        let start = s.resolved_start_ms().filter(|&v| v >= 0)?;
        let end = s.resolved_end_ms().filter(|&v| v > start)?;
        Some((start, end))
    };

    let recap = if dto.no_recap {
        None
    } else {
        valid_pair(&dto.recap)
    };
    let intro = if dto.no_intro {
        None
    } else {
        valid_pair(&dto.intro)
    };
    let outro_start = if dto.no_outro {
        None
    } else {
        dto.outro
            .as_ref()
            .and_then(|o| o.resolved_start_ms())
            .filter(|&v| v >= 0)
    };
    let outro_end = if dto.no_outro {
        None
    } else {
        dto.outro
            .as_ref()
            .and_then(|o| o.resolved_end_ms())
            .filter(|&end| outro_start.map(|st| end > st).unwrap_or(false))
    };

    let out = DetectedSkipSegments {
        recap_start_ms: recap.map(|p| p.0),
        recap_end_ms: recap.map(|p| p.1),
        intro_start_ms: intro.map(|p| p.0),
        intro_end_ms: intro.map(|p| p.1),
        outro_start_ms: outro_start,
        outro_end_ms: outro_end,
        is_fallback_outro: false,
        no_recap: dto.no_recap,
        no_intro: dto.no_intro,
        no_outro: dto.no_outro,
    };
    if out.has_any_info() {
        Some(out)
    } else {
        None
    }
}

/// Returns up to 3 sibling episode numbers in the same season in priority order:
/// previous, next, then E1 (padding with episode+2/+3 only when episode == 1 so >= 2 exist).
pub fn sibling_episode_candidates(episode: i32) -> Vec<i32> {
    if episode <= 0 {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(3);
    let mut seen = HashSet::with_capacity(3);
    if episode > 1 && seen.insert(episode - 1) {
        out.push(episode - 1);
    }
    if out.len() < 3 && seen.insert(episode + 1) {
        out.push(episode + 1);
    }
    if episode != 1 && out.len() < 3 && seen.insert(1) {
        out.push(1);
    }
    let mut extra = episode + 2;
    while out.len() < 2 {
        if seen.insert(extra) {
            out.push(extra);
        }
        extra += 1;
    }
    out
}

fn median_i64(sorted: &[i64]) -> i64 {
    let mid = sorted.len() / 2;
    if sorted.len() % 2 == 1 {
        sorted[mid]
    } else {
        (sorted[mid - 1] + sorted[mid]) / 2
    }
}

/// Given intros from sibling episodes, returns median `(start_ms, end_ms)` when at least 2
/// siblings agree within +/- 3 s on both start and end. Never borrows recap or outro.
pub fn compute_borrowed_intro(intros: &[(i64, i64)]) -> Option<(i64, i64)> {
    let valid: Vec<(i64, i64)> = intros
        .iter()
        .copied()
        .filter(|&(s, e)| s >= 0 && e > s)
        .collect();
    if valid.len() < 2 {
        return None;
    }

    let mut best_cluster: Vec<(i64, i64)> = Vec::new();
    for &anchor in &valid {
        let cluster: Vec<(i64, i64)> = valid
            .iter()
            .copied()
            .filter(|&(s, e)| {
                (s - anchor.0).abs() <= SIBLING_TOLERANCE_MS
                    && (e - anchor.1).abs() <= SIBLING_TOLERANCE_MS
            })
            .collect();
        if cluster.len() >= 2 {
            let min_s = cluster.iter().map(|p| p.0).min().unwrap();
            let max_s = cluster.iter().map(|p| p.0).max().unwrap();
            let min_e = cluster.iter().map(|p| p.1).min().unwrap();
            let max_e = cluster.iter().map(|p| p.1).max().unwrap();
            if max_s - min_s <= SIBLING_TOLERANCE_MS
                && max_e - min_e <= SIBLING_TOLERANCE_MS
                && cluster.len() > best_cluster.len()
            {
                best_cluster = cluster;
            }
        }
    }

    if best_cluster.len() < 2 {
        'outer: for i in 0..valid.len() {
            for j in (i + 1)..valid.len() {
                let a = valid[i];
                let b = valid[j];
                if (a.0 - b.0).abs() <= SIBLING_TOLERANCE_MS
                    && (a.1 - b.1).abs() <= SIBLING_TOLERANCE_MS
                {
                    best_cluster = vec![a, b];
                    break 'outer;
                }
            }
        }
    }

    if best_cluster.len() < 2 {
        return None;
    }

    let mut starts: Vec<i64> = best_cluster.iter().map(|p| p.0).collect();
    let mut ends: Vec<i64> = best_cluster.iter().map(|p| p.1).collect();
    starts.sort_unstable();
    ends.sort_unstable();
    let med_s = median_i64(&starts);
    let med_e = median_i64(&ends);
    if med_s >= 0 && med_e > med_s {
        Some((med_s, med_e))
    } else {
        None
    }
}

async fn fetch_single_episode_at(
    base_url: &str,
    client: &Client,
    clean_imdb: &str,
    is_movie: bool,
    season: Option<i32>,
    episode: Option<i32>,
) -> Option<DetectedSkipSegments> {
    let cache_key = if is_movie {
        format!("{clean_imdb}:movie")
    } else {
        format!(
            "{clean_imdb}:{}:{}",
            season.unwrap_or(0),
            episode.unwrap_or(0)
        )
    };
    if let Ok(guard) = cache().lock() {
        if let Some(cached) = guard.episodes.get(&cache_key) {
            return if cached.has_any_info() {
                Some(cached.clone())
            } else {
                None
            };
        }
    }

    let url = if is_movie {
        format!("{base_url}/segments?imdb_id={clean_imdb}&is_movie=true")
    } else {
        format!(
            "{base_url}/segments?imdb_id={clean_imdb}&season={}&episode={}",
            season.unwrap_or(0),
            episode.unwrap_or(0)
        )
    };

    let mut negative_cache = false;
    let parsed = match client
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await
    {
        Ok(resp) => {
            if resp.status().as_u16() == 404 {
                negative_cache = true;
                None
            } else if !resp.status().is_success() {
                None
            } else {
                negative_cache = true;
                resp.text()
                    .await
                    .ok()
                    .and_then(|body| parse_introdb_segments(&body))
            }
        }
        Err(_) => None,
    };

    if parsed.is_some() || negative_cache {
        if let Ok(mut guard) = cache().lock() {
            if guard.episodes.len() >= MAX_CACHE_ENTRIES {
                guard.episodes.clear();
            }
            guard
                .episodes
                .insert(cache_key, parsed.clone().unwrap_or_default());
        }
    }

    parsed.filter(|p| p.has_any_info())
}

async fn fetch_borrowed_season_intro_at(
    base_url: &str,
    client: &Client,
    clean_imdb: &str,
    season: i32,
    episode: i32,
) -> Option<(i64, i64)> {
    let season_key = format!("{base_url}|{clean_imdb}:{season}");
    if let Ok(guard) = cache().lock() {
        if let Some(cached) = guard.season_intros.get(&season_key) {
            return *cached;
        }
    }

    let candidates = sibling_episode_candidates(episode);
    if candidates.len() < 2 {
        return None;
    }

    let sem = std::sync::Arc::new(Semaphore::new(SIBLING_CONCURRENCY));
    let fut = async {
        let mut handles = Vec::with_capacity(candidates.len());
        for ep in candidates {
            let sem_c = sem.clone();
            let cli = client.clone();
            let base = base_url.to_string();
            let imdb = clean_imdb.to_string();
            handles.push(tokio::spawn(async move {
                let _permit = sem_c.acquire().await.ok()?;
                let seg = fetch_single_episode_at(
                    &base,
                    &cli,
                    &imdb,
                    false,
                    Some(season),
                    Some(ep),
                )
                .await?;
                if !seg.no_intro {
                    if let (Some(s), Some(e)) = (seg.intro_start_ms, seg.intro_end_ms) {
                        if e > s {
                            return Some((s, e));
                        }
                    }
                }
                None
            }));
        }
        let mut intros = Vec::new();
        for h in handles {
            if let Ok(Some(pair)) = h.await {
                intros.push(pair);
            }
        }
        intros
    };

    let intros = tokio::time::timeout(Duration::from_millis(SIBLING_TIMEOUT_MS), fut)
        .await
        .ok()?;
    let consensus = compute_borrowed_intro(&intros);
    if let Ok(mut guard) = cache().lock() {
        if guard.season_intros.len() >= MAX_CACHE_ENTRIES {
            guard.season_intros.clear();
        }
        guard.season_intros.insert(season_key, consensus);
    }
    consensus
}

pub async fn fetch_segments(
    imdb_id: &str,
    media_type: &str,
    season: Option<i32>,
    episode: Option<i32>,
    allow_sibling_borrow: bool,
) -> Option<DetectedSkipSegments> {
    let clean = imdb_id.trim().to_ascii_lowercase();
    if !clean.starts_with("tt") || clean.len() < 6 || !clean[2..].chars().all(|c| c.is_ascii_digit())
    {
        return None;
    }
    let is_movie = media_type.eq_ignore_ascii_case("movie");
    if !is_movie {
        let s = season?;
        let e = episode?;
        if s <= 0 || e <= 0 {
            return None;
        }
    }

    let client = introdb_client();
    let primary = fetch_single_episode_at(BASE_URL, &client, &clean, is_movie, season, episode).await;
    if is_movie || !allow_sibling_borrow {
        return primary.filter(|p| p.has_any_info());
    }
    if primary
        .as_ref()
        .map(|p| p.intro_start_ms.is_some() || p.no_intro)
        .unwrap_or(false)
    {
        return primary.filter(|p| p.has_any_info());
    }

    let borrowed =
        fetch_borrowed_season_intro_at(BASE_URL, &client, &clean, season?, episode?).await?;
    let mut merged = primary.unwrap_or_default();
    merged.intro_start_ms = Some(borrowed.0);
    merged.intro_end_ms = Some(borrowed.1);
    if merged.has_any_info() {
        Some(merged)
    } else {
        None
    }
}

#[cfg(test)]
mod introdb_tests {
    use super::*;

    #[test]
    fn parses_ms_and_sec_and_suppression_flags() {
        let raw = r#"{
            "recap": {"start_sec": 0.0, "end_sec": 25.5},
            "intro": {"start_ms": 30000, "end_ms": 95000},
            "outro": {"start_sec": 1300.0},
            "no_recap": true
        }"#;
        let seg = parse_introdb_segments(raw).expect("valid segments");
        assert!(seg.no_recap);
        assert_eq!(seg.recap_start_ms, None, "no_recap suppresses recap");
        assert_eq!(seg.intro_start_ms, Some(30_000));
        assert_eq!(seg.intro_end_ms, Some(95_000));
        assert_eq!(seg.outro_start_ms, Some(1_300_000));
        assert_eq!(seg.outro_end_ms, None);

        let sup = r#"{"no_intro": true, "no_outro": true, "intro": {"start_sec": 10, "end_sec": 50}}"#;
        let seg2 = parse_introdb_segments(sup).expect("suppression flags carry info");
        assert!(seg2.no_intro && seg2.no_outro);
        assert_eq!(seg2.intro_start_ms, None);
        assert_eq!(seg2.outro_start_ms, None);
    }

    #[test]
    fn sibling_candidates_capped_at_three_in_priority_order() {
        assert_eq!(sibling_episode_candidates(1), vec![2, 3]);
        assert_eq!(sibling_episode_candidates(2), vec![1, 3]);
        assert_eq!(sibling_episode_candidates(5), vec![4, 6, 1]);
        assert!(sibling_episode_candidates(0).is_empty());
    }

    #[test]
    fn borrowed_intro_requires_two_siblings_within_3s() {
        assert_eq!(compute_borrowed_intro(&[(30_000, 90_000)]), None);
        assert_eq!(
            compute_borrowed_intro(&[(30_000, 90_000), (35_000, 90_000)]),
            None
        );
        assert_eq!(
            compute_borrowed_intro(&[
                (30_000, 90_000),
                (32_000, 92_000),
                (120_000, 180_000)
            ]),
            Some((31_000, 91_000))
        );
    }
}
