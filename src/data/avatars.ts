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

// All 66 Crystal Profile Avatars — exact match to Android `ProfileAvatars.kt`
// Animals (22), Characters (19), People (25)
export const PROFILE_AVATARS: ProfileAvatar[] = [
  // Animals (22)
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
  { key: "panda", src: "/avatars/av_panda.webp", group: "animals", glowHex: "#C3C2C2" },
  { key: "elephant", src: "/avatars/av_elephant.webp", group: "animals", glowHex: "#93C0E5" },
  { key: "cow", src: "/avatars/av_cow.webp", group: "animals", glowHex: "#986F53" },
  { key: "pig", src: "/avatars/av_pig.webp", group: "animals", glowHex: "#EEB1B0" },

  // Characters (19)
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
  { key: "ninja", src: "/avatars/av_ninja.webp", group: "characters", glowHex: "#B8321E" },
  { key: "viking", src: "/avatars/av_viking.webp", group: "characters", glowHex: "#9C7A3C" },

  // People (25)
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
  { key: "woman_hijab", src: "/avatars/av_woman_hijab.webp", group: "people", glowHex: "#5C85BE" },
  { key: "man_beard", src: "/avatars/av_man_beard.webp", group: "people", glowHex: "#8E794D" },
  { key: "girl_apricot", src: "/avatars/av_girl_apricot.webp", group: "people", glowHex: "#E6A06F" },
  { key: "man_paprika", src: "/avatars/av_man_paprika.webp", group: "people", glowHex: "#A55637" },
  { key: "woman_afro", src: "/avatars/av_woman_afro.webp", group: "people", glowHex: "#7D4527" },
  { key: "man_flaxen", src: "/avatars/av_man_flaxen.webp", group: "people", glowHex: "#E6C685" },
  { key: "woman_scarlet", src: "/avatars/av_woman_scarlet.webp", group: "people", glowHex: "#B43E34" },
  { key: "teen_glasses", src: "/avatars/av_teen_glasses.webp", group: "people", glowHex: "#78797D" },
  { key: "woman_orchid", src: "/avatars/av_woman_orchid.webp", group: "people", glowHex: "#BA7DA3" },
  { key: "baseball_cap", src: "/avatars/av_baseball_cap.webp", group: "people", glowHex: "#6B6C42" },
  { key: "woman_peacock", src: "/avatars/av_woman_peacock.webp", group: "people", glowHex: "#446B63" },
  { key: "gamer", src: "/avatars/av_gamer.webp", group: "people", glowHex: "#6B3AC8" },
  { key: "woman_vanilla", src: "/avatars/av_woman_vanilla.webp", group: "people", glowHex: "#E4C79A" },
  { key: "punk", src: "/avatars/av_punk.webp", group: "people", glowHex: "#E0662A" },
  { key: "queen", src: "/avatars/av_queen.webp", group: "people", glowHex: "#7A3D7E" },
];

const AVATAR_BY_KEY = new Map(PROFILE_AVATARS.map((a) => [a.key, a]));

// Exact match to Android `LegacyAvatarKeyMap` in `ProfileAvatars.kt`
export const LEGACY_AVATAR_KEY_MAP: Record<string, string> = {
  tiger: "panther",
  rabbit: "bunny",
  octopus: "frog",
  mage: "wizard",
  superhero: "man_navy",
  genie: "lamassu",
  cook: "chef",
  scientist: "crystal_head",
  person_nora: "woman_amethyst",
  person_tariq: "man_navy",
  person_layla: "woman_rose",
  person_amara: "woman_blue",
  person_clara: "girl_lilac",
  person_kenji: "head_crimson",
  person_samira: "artist",
  person_zayd: "king",
  person_hana: "chef",
  person_karim: "elder",
  person_maya: "girl_lilac",
  person_adam: "boy_mint",
  person_yara: "woman_amethyst",
  person_leo: "boy_mint",
  person_sara: "woman_rose",
  paw: "dog",
  rocket: "astronaut",
  football: "lion",
  basketball: "panther",
  music: "artist",
  heart: "cat",
  moon: "owl",
  sun: "fox",
  flower: "woman_rose",
  tree: "koala",
  bolt: "man_navy",
  diamond: "lamassu",
  bee: "frog",
  bird: "penguin",
  movie: "detective",
  headphones: "head_crimson",
  palette: "artist",
  sparkle: "wizard",
  cake: "chef",
  icecream: "bear",
  castle: "dragon",
  wave: "frog",
  baby: "bear",
  anchor: "wolf",
  person_classic: "woman_amethyst",
  person_glasses: "head_crimson",
  person_shades: "boy_mint",
  person_cap: "boy_mint",
  person_bob: "girl_lilac",
  person_bun: "woman_amethyst",
  whale: "frog",
  butterfly: "unicorn",
  crown: "lion",
  aurora: "elf",
  prism: "crystal_head",
  orbit: "astronaut",
  compass: "detective",
};

export function avatarForKey(key: string | null | undefined): ProfileAvatar | null {
  if (!key || !key.trim()) return null;
  const direct = AVATAR_BY_KEY.get(key);
  if (direct) return direct;
  const mapped = LEGACY_AVATAR_KEY_MAP[key];
  return mapped ? AVATAR_BY_KEY.get(mapped) ?? null : null;
}

export function profileInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${words[0][0]}${words[1][0]}`.toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return "?";
}
