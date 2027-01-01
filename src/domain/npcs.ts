export type NpcId = 'foreman_kael' | 'assayer_vex' | 'vaultkeeper_orin';

export interface NpcProfile {
  readonly id: NpcId;
  readonly name: string;
  readonly title: string;
  readonly station: string;
  readonly portraitGif: string;
  readonly portraitPng: string;
  readonly relatedCommands: readonly string[];
  readonly bio: string;
  readonly quotes: readonly string[];
}

export const PIXEL_ASSETS = [
  'cinderlode_avatar.png',
  'cinderlode_avatar.gif',
  'npc_foreman_kael.png',
  'npc_foreman_kael.gif',
  'npc_assayer_vex.png',
  'npc_assayer_vex.gif',
  'npc_vaultkeeper_orin.png',
  'npc_vaultkeeper_orin.gif',
  'anim_mining_vein.gif',
  'anim_smelter_furnace.gif',
] as const;

export const NPCS: Record<NpcId, NpcProfile> = {
  foreman_kael: {
    id: 'foreman_kael',
    name: 'Foreman Kael',
    title: 'Subterranean Shaft Foreman',
    station: 'Deep Vein Shafts (Depths 1–3)',
    portraitGif: 'npc_foreman_kael.gif',
    portraitPng: 'npc_foreman_kael.png',
    relatedCommands: ['/mine', '/inventory'],
    bio: 'Thirty years down in the basalt seams. Kael tracks every pickaxe swing, stamina gauge, and overheat warning before a shaft collapses.',
    quotes: [
      'Watch the heat gauge. A melted bit costs more than a lost seam.',
      'Depth 3 pays in Oxblood Core, if your rig can take the pressure.',
      'Every fleck comes out of the rock honest — no shortcuts down here.',
    ],
  },
  assayer_vex: {
    id: 'assayer_vex',
    name: 'Assayer Vex',
    title: 'Chief Foundry Metallurgist',
    station: 'The Oxblood Crucible',
    portraitGif: 'npc_assayer_vex.gif',
    portraitPng: 'npc_assayer_vex.png',
    relatedCommands: ['/smelt', '/inventory'],
    bio: 'Vex runs the high-heat reduction furnaces that turn raw slag into circulating Shards and refine rare Oxblood Core into stamped Bullion.',
    quotes: [
      'Raw ore is dead weight until the furnace takes its 4% cut.',
      'Bring me Oxblood Core and Shard fuel, and I will pour you pure Bullion.',
      'The crucible does not negotiate. Clean metal, exact weight, every pour.',
    ],
  },
  vaultkeeper_orin: {
    id: 'vaultkeeper_orin',
    name: 'Vaultkeeper Orin',
    title: 'Warden of the Double-Entry Ledger',
    station: 'Obsidian Reserve Vaults',
    portraitGif: 'npc_vaultkeeper_orin.gif',
    portraitPng: 'npc_vaultkeeper_orin.png',
    relatedCommands: ['/balance', '/daily', '/vault', '/deposit', '/withdraw', '/transfer', '/audit-supply'],
    bio: 'Orin signs every debit and credit in the reserve books. Not a single fleck enters or leaves the vault without a zero-sum balancing entry.',
    quotes: [
      'Every Shard minted has a matching debit. The ledger never forgets.',
      'Upgrade your vault tier early — loose coin in a wallet invites waste.',
      'One percent on transfers burns straight to the sink. Keeps the vein lean.',
    ],
  },
};

export function isNpcId(raw: string): raw is NpcId {
  return Object.prototype.hasOwnProperty.call(NPCS, raw);
}

export function listNpcs(): readonly NpcProfile[] {
  return [NPCS.foreman_kael, NPCS.assayer_vex, NPCS.vaultkeeper_orin];
}

export function pickNpcQuote(id: NpcId, seed: number): string {
  const quotes = NPCS[id].quotes;
  const idx = Math.abs(Math.trunc(seed)) % quotes.length;
  return quotes[idx]!;
}
