export type AvatarGroup = "animals" | "characters" | "people";

export interface ProfileAvatar {
  key: string;
  src: string;
  group: AvatarGroup;
  glowHex: string;
}

export const MONOGRAM_TINTS: number[] = [
  0xffd3d3d3,
  0xffd97736,
  0xff8c3b5e,
  0xff0e7c7b,
  0xff345372,
  0xff10b981,
  0xff4f46e5,
  0xff8b5cf6,
  0xff06b6d4,
  0xffec4899,
  0xffd9a441,
  0xffbe3455,
];

// 45 Original Crystal Profile Avatars (Quern v1.10.0+)
export const PROFILE_AVATARS: ProfileAvatar[] = [
  // Animals (18)
  { key: "panther", src: "/avatars/av_panther.webp", group: "animals", glowHex: "#686D7A" },
  { key: "eagle", src: "/avatars/av_eagle.webp", group: "animals", glowHex: "#D0D3DC" },
  { key: "dragon", src: "/avatars/av_dragon.webp", group: "animals", glowHex: "#944228" },
  { key: "penguin", src: "/avatars/av_penguin.webp", group: "animals", glowHex: "#0690A0" },
  { key: "cat", src: "/avatars/av_cat.webp", group: "animals", glowHex: "#AF1662" },
  { key: "fox", src: "/avatars/av_fox.webp", group: "animals", glowHex: "#CA661C" },
  { key: "bear", src: "/avatars/av_bear.webp", group: "animals", glowHex: "#AFCD69" },
  { key: "pegasus", src: "/avatars/av_pegasus.webp", group: "animals", glowHex: "#26737A" },
  { key: "lion", src: "/avatars/av_lion.webp", group: "animals", glowHex: "#7A4D27" },
  { key: "unicorn", src: "/avatars/av_unicorn.webp", group: "animals", glowHex: "#433998" },
  { key: "bunny", src: "/avatars/av_bunny.webp", group: "animals", glowHex: "#DE9096" },
  { key: "owl", src: "/avatars/av_owl.webp", group: "animals", glowHex: "#2E7149" },
  { key: "eagle_blue", src: "/avatars/av_eagle_blue.webp", group: "animals", glowHex: "#1063D5" },
  { key: "wolf", src: "/avatars/av_wolf.webp", group: "animals", glowHex: "#29297A" },
  { key: "phoenix", src: "/avatars/av_phoenix.webp", group: "animals", glowHex: "#EC8667" },
  { key: "koala", src: "/avatars/av_koala.webp", group: "animals", glowHex: "#8C9BAD" },
  { key: "frog", src: "/avatars/av_frog.webp", group: "animals", glowHex: "#D8BF59" },
  { key: "dog", src: "/avatars/av_dog.webp", group: "animals", glowHex: "#955018" },

  // Characters (17)
  { key: "king", src: "/avatars/av_king.webp", group: "characters", glowHex: "#B48950" },
  { key: "ruby", src: "/avatars/av_ruby.webp", group: "characters", glowHex: "#890717" },
  { key: "robot", src: "/avatars/av_robot.webp", group: "characters", glowHex: "#E7AE40" },
  { key: "star", src: "/avatars/av_star.webp", group: "characters", glowHex: "#4BA6C2" },
  { key: "crystal_head", src: "/avatars/av_crystal_head.webp", group: "characters", glowHex: "#EBE7E5" },
  { key: "mask_aurora", src: "/avatars/av_mask_aurora.webp", group: "characters", glowHex: "#648BAB" },
  { key: "mask_jade", src: "/avatars/av_mask_jade.webp", group: "characters", glowHex: "#407251" },
  { key: "lamassu", src: "/avatars/av_lamassu.webp", group: "characters", glowHex: "#031F74" },
  { key: "head_crimson", src: "/avatars/av_head_crimson.webp", group: "characters", glowHex: "#7A1330" },
  { key: "astronaut", src: "/avatars/av_astronaut.webp", group: "characters", glowHex: "#117DCA" },
  { key: "mask_ruby", src: "/avatars/av_mask_ruby.webp", group: "characters", glowHex: "#7A0513" },
  { key: "elf", src: "/avatars/av_elf.webp", group: "characters", glowHex: "#2C7A14" },
  { key: "wizard", src: "/avatars/av_wizard.webp", group: "characters", glowHex: "#5F70B4" },
  { key: "ghost", src: "/avatars/av_ghost.webp", group: "characters", glowHex: "#B0C8E9" },
  { key: "alien", src: "/avatars/av_alien.webp", group: "characters", glowHex: "#2D7A03" },
  { key: "vampire", src: "/avatars/av_vampire.webp", group: "characters", glowHex: "#7A070E" },
  { key: "detective", src: "/avatars/av_detective.webp", group: "characters", glowHex: "#604E7A" },

  // People (10)
  { key: "girl_lilac", src: "/avatars/av_girl_lilac.webp", group: "people", glowHex: "#AB93D8" },
  { key: "woman_amethyst", src: "/avatars/av_woman_amethyst.webp", group: "people", glowHex: "#4C257A" },
  { key: "boy_mint", src: "/avatars/av_boy_mint.webp", group: "people", glowHex: "#5FBCA3" },
  { key: "elder", src: "/avatars/av_elder.webp", group: "people", glowHex: "#725E53" },
  { key: "woman_rose", src: "/avatars/av_woman_rose.webp", group: "people", glowHex: "#A66556" },
  { key: "man_navy", src: "/avatars/av_man_navy.webp", group: "people", glowHex: "#253E7A" },
  { key: "family", src: "/avatars/av_family.webp", group: "people", glowHex: "#D8D2CB" },
  { key: "woman_blue", src: "/avatars/av_woman_blue.webp", group: "people", glowHex: "#0B8AE0" },
  { key: "chef", src: "/avatars/av_chef.webp", group: "people", glowHex: "#D9BCA4" },
  { key: "artist", src: "/avatars/av_artist.webp", group: "people", glowHex: "#D15A49" },
];

const AVATAR_BY_KEY = new Map(PROFILE_AVATARS.map((a) => [a.key, a]));

const LEGACY_KEY_MAP: Record<string, string> = {
  // v1.8 Fluent/DiceBear -> v1.10 Crystal
  tiger: "panther",
  panda: "bear",
  rabbit: "bunny",
  octopus: "phoenix",
  mage: "wizard",
  ninja: "mask_ruby",
  superhero: "eagle_blue",
  genie: "mask_aurora",
  cook: "chef",
  scientist: "crystal_head",
  person_nora: "woman_amethyst",
  person_tariq: "man_navy",
  person_layla: "woman_rose",
  person_amara: "woman_blue",
  person_clara: "girl_lilac",
  person_kenji: "boy_mint",
  person_samira: "woman_amethyst",
  person_zayd: "man_navy",
  person_hana: "girl_lilac",
  person_karim: "elder",
  person_maya: "woman_rose",
  person_adam: "boy_mint",
  person_yara: "woman_blue",
  person_leo: "family",
  person_sara: "artist",
  // Older icon keys
  paw: "dog",
  rocket: "astronaut",
  gamer: "robot",
  football: "lion",
  basketball: "panther",
  music: "woman_amethyst",
  heart: "cat",
  moon: "owl",
  sun: "fox",
  flower: "woman_rose",
  tree: "koala",
  bolt: "eagle_blue",
  diamond: "ruby",
  bee: "frog",
  bird: "penguin",
  movie: "detective",
  headphones: "boy_mint",
  palette: "artist",
  sparkle: "wizard",
  cake: "chef",
  icecream: "bear",
  castle: "dragon",
  wave: "phoenix",
  baby: "bear",
  anchor: "wolf",
};

export function avatarForKey(key: string | null | undefined): ProfileAvatar | null {
  if (!key) return null;
  const direct = AVATAR_BY_KEY.get(key);
  if (direct) return direct;
  const mapped = LEGACY_KEY_MAP[key];
  return mapped ? AVATAR_BY_KEY.get(mapped) ?? null : null;
}

export function profileInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${words[0][0]}${words[1][0]}`.toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return "Q";
}
