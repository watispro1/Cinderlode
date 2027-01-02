(() => {
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Respect prefers-reduced-motion by using static PNG portraits when available
  if (prefersReducedMotion) {
    document.querySelectorAll('img[data-png]').forEach((img) => {
      const png = img.getAttribute('data-png');
      if (png) img.setAttribute('src', png);
    });
  }

  function assetUrl(gifPath, pngPath) {
    return prefersReducedMotion && pngPath ? pngPath : gifPath;
  }

  // --- Interactive Discord Embed Simulator ---
  const state = {
    shd: 10000, // 100.00 SHD (flecks)
    bln: 0, // micro-bars
    copperOre: 4,
    oxbloodCore: 1,
    stamina: 90,
    heat: 15,
    vaultTier: 1,
  };

  function fmtShd(flecks) {
    const sign = flecks < 0 ? '-' : '';
    const abs = Math.abs(flecks);
    return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')} SHD`;
  }

  function fmtBln(micro) {
    const whole = Math.floor(micro / 1000000);
    const frac = Math.floor((micro % 1000000) / 100);
    return `${whole}.${String(frac).padStart(4, '0')} BLN`;
  }

  const simEmbed = document.getElementById('sim-embed');
  const simTitle = document.getElementById('sim-embed-title');
  const simDesc = document.getElementById('sim-embed-desc');
  const simFields = document.getElementById('sim-embed-fields');
  const simThumb = document.getElementById('sim-embed-thumb');
  const simFooter = document.getElementById('sim-embed-footer');
  const simBar = document.getElementById('sim-ledger-bar');

  function updateLedgerBar() {
    if (simBar) {
      simBar.textContent = `${fmtShd(state.shd)} · ${fmtBln(state.bln)}`;
    }
  }

  function renderSim(spec) {
    if (!simEmbed || !simTitle || !simDesc || !simFields || !simThumb || !simFooter) return;
    simEmbed.dataset.tone = spec.tone;
    simTitle.textContent = spec.title;
    simDesc.textContent = spec.desc;
    simThumb.src = assetUrl(spec.gif, spec.png);
    simThumb.alt = spec.alt;
    simFooter.textContent = spec.footer;

    simFields.textContent = '';
    for (const [k, v] of spec.fields) {
      const wrap = document.createElement('div');
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = v;
      wrap.append(dt, dd);
      simFields.append(wrap);
    }
    updateLedgerBar();
  }

  const SIM_HANDLERS = {
    mine() {
      state.shd += 3500;
      state.copperOre += 2;
      state.stamina = Math.max(10, state.stamina - 18);
      state.heat = Math.min(88, state.heat + 24);
      renderSim({
        tone: 'copper',
        title: 'Vein Extraction — Depth 2',
        desc: 'Extracted 2× Copper Ore and 35.00 SHD.',
        gif: './assets/pixel/anim_mining_vein.gif',
        png: './assets/pixel/npc_foreman_kael.png',
        alt: 'Animated mining pickaxe striking ore vein',
        footer: 'Foreman Kael — "Watch the heat gauge. A melted bit costs more than a lost seam."',
        fields: [
          ['Vein Stamina', `${state.stamina}/100`],
          ['Pickaxe Heat', `${state.heat}%`],
          ['Wallet', fmtShd(state.shd)],
        ],
      });
    },
    smelt() {
      const fuel = 1500;
      const grossBln = 50000;
      const feeBln = 2000;
      const netBln = grossBln - feeBln;
      if (state.shd >= fuel) {
        state.shd -= fuel;
        state.bln += netBln;
      }
      renderSim({
        tone: 'copper',
        title: 'Furnace Refining — Oxblood Core',
        desc: 'Smelted 1× Oxblood Core into 0.0480 BLN (4% refining fee burned).',
        gif: './assets/pixel/anim_smelter_furnace.gif',
        png: './assets/pixel/npc_assayer_vex.png',
        alt: 'Animated pixel art smelter furnace',
        footer: 'Assayer Vex — "Bring me Oxblood Core and Shard fuel, and I will pour you pure Bullion."',
        fields: [
          ['Fuel Burned', '15.00 SHD'],
          ['Refining Fee (4%)', '0.0020 BLN'],
          ['Bullion Wallet', fmtBln(state.bln)],
        ],
      });
    },
    vault() {
      const cap = 50000 * state.vaultTier * state.vaultTier;
      const nextCost = 25000 * (state.vaultTier + 1) * (state.vaultTier + 1);
      renderSim({
        tone: 'obsidian',
        title: `Bank Vault — Tier ${state.vaultTier}`,
        desc: `Protected capacity ${fmtShd(cap)}. Upgrade to Tier ${state.vaultTier + 1} for ${fmtShd(nextCost)}.`,
        gif: './assets/pixel/npc_vaultkeeper_orin.gif',
        png: './assets/pixel/npc_vaultkeeper_orin.png',
        alt: 'Animated portrait of Vaultkeeper Orin',
        footer: 'Vaultkeeper Orin — "Upgrade your vault tier early — loose coin in a wallet invites waste."',
        fields: [
          ['Vault Tier', `Tier ${state.vaultTier}`],
          ['Capacity', fmtShd(cap)],
          ['Wallet', fmtShd(state.shd)],
        ],
      });
    },
    daily() {
      state.shd += 12000;
      renderSim({
        tone: 'copper',
        title: 'Daily Stipend Claimed',
        desc: 'Minted 120.00 SHD (Streak Day 5, +20% · rolling 24h cooldown).',
        gif: './assets/pixel/cinderlode_avatar.gif',
        png: './assets/pixel/cinderlode_avatar.png',
        alt: 'Animated Cinderlode copper ingot emblem',
        footer: 'Vaultkeeper Orin — "Every Shard minted has a matching debit. The ledger never forgets."',
        fields: [
          ['Streak', 'Day 5 (+20%)'],
          ['Cooldown', '24h rolling'],
          ['Wallet', fmtShd(state.shd)],
        ],
      });
    },
    transfer() {
      renderSim({
        tone: 'copper',
        title: 'Transfer Receipt',
        desc: 'Transferred 9.90 SHD net to @miner (1% fee burned to system:sink_burn).',
        gif: './assets/pixel/npc_vaultkeeper_orin.gif',
        png: './assets/pixel/npc_vaultkeeper_orin.png',
        alt: 'Animated portrait of Vaultkeeper Orin',
        footer: 'Vaultkeeper Orin — "One percent on transfers burns straight to the sink. Keeps the vein lean."',
        fields: [
          ['Gross', '10.00 SHD'],
          ['Fee Burned (1%)', '0.10 SHD'],
          ['Net Delivered', '9.90 SHD'],
        ],
      });
    },
    audit() {
      renderSim({
        tone: 'copper',
        title: 'Supply Audit — Conserved',
        desc: 'All account balances, ledger entries, per-transaction sums, and references reconciled cleanly.',
        gif: './assets/pixel/cinderlode_avatar.gif',
        png: './assets/pixel/cinderlode_avatar.png',
        alt: 'Animated Cinderlode ingot emblem',
        footer: 'Deferred ephemeral check · Manage Server permission only (zero Administrator)',
        fields: [
          ['Account / Ledger Drift', '0.00 SHD · 0.0000 BLN'],
          ['Unbalanced Txs', '0'],
          ['Mismatches / Negatives', '0 / 0'],
        ],
      });
    },
  };

  document.querySelectorAll('[data-sim]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-sim');
      if (!key || !SIM_HANDLERS[key]) return;
      document.querySelectorAll('[data-sim]').forEach((b) => {
        b.setAttribute('aria-pressed', String(b === btn));
      });
      SIM_HANDLERS[key]();
    });
  });

  // Initial render
  SIM_HANDLERS.mine();

  // --- NPC Dialogue Cycler ---
  const NPC_QUOTES = {
    foreman_kael: [
      'Watch the heat gauge. A melted bit costs more than a lost seam.',
      'Depth 3 pays in Oxblood Core, if your rig can take the pressure.',
      'Every fleck comes out of the rock honest — no shortcuts down here.',
    ],
    assayer_vex: [
      'Raw ore is dead weight until the furnace takes its 4% cut.',
      'Bring me Oxblood Core and Shard fuel, and I will pour you pure Bullion.',
      'The crucible does not negotiate. Clean metal, exact weight, every pour.',
    ],
    vaultkeeper_orin: [
      'Every Shard minted has a matching debit. The ledger never forgets.',
      'Upgrade your vault tier early — loose coin in a wallet invites waste.',
      'One percent on transfers burns straight to the sink. Keeps the vein lean.',
    ],
  };
  const npcIdx = { foreman_kael: 0, assayer_vex: 0, vaultkeeper_orin: 0 };

  document.querySelectorAll('[data-talk]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-talk');
      if (!id || !NPC_QUOTES[id]) return;
      npcIdx[id] = (npcIdx[id] + 1) % NPC_QUOTES[id].length;
      const card = btn.closest('.npc-card');
      const quoteEl = card?.querySelector('[data-quote-target]');
      if (quoteEl) {
        quoteEl.textContent = `"${NPC_QUOTES[id][npcIdx[id]]}"`;
      }
    });
  });

  // --- Command Reference Grid & Category Filter ---
  const COMMANDS = [
    { syntax: '/mine [depth]', cat: 'mining', tag: 'Mining', desc: 'Spend Vein Stamina (1/6m regen with fractional remainder preserved), manage Pickaxe Heat, and extract raw ore + Shards.' },
    { syntax: '/inventory [user]', cat: 'mining', tag: 'Mining', desc: 'Inspect raw ore satchel, live Vein Stamina, Pickaxe Heat, daily streak, and Vault tier.' },
    { syntax: '/smelt <ore> <qty|all>', cat: 'mining', tag: 'Refining', desc: 'Refine Copper Ore, Iron Slag, or Deep Quartz into SHD — or Oxblood Core into scarce BLN (4% fee + Shard fuel burn).' },
    { syntax: '/balance [user]', cat: 'vault', tag: 'Ledger', desc: 'View Shard wallet, protected Bank Vault, Bullion, escrow balances, and raw ore holdings.' },
    { syntax: '/daily', cat: 'vault', tag: 'Stipend', desc: 'Rolling 24-hour Shard stipend (100.00 SHD base, +5%/day streak after day 1, +50% cap on day 11, 48h streak window).' },
    { syntax: '/vault [status|upgrade]', cat: 'vault', tag: 'Vault', desc: 'Check vault capacity or burn quadratic Shard cost (250 × tier² SHD) to unlock the next tier (up to Tier 20).' },
    { syntax: '/deposit <amount|all>', cat: 'vault', tag: 'Vault', desc: 'Atomically move Shards from your wallet into your protected bank vault up to capacity.' },
    { syntax: '/withdraw <amount|all>', cat: 'vault', tag: 'Vault', desc: 'Atomically move Shards from your bank vault back into your circulating wallet.' },
    { syntax: '/transfer <user> <currency> <amount>', cat: 'vault', tag: 'Ledger', desc: 'Send SHD or BLN to another player with a 1% fee (min 1 minor unit) burned to system:sink_burn. Self-transfers blocked.' },
    { syntax: '/npc [character]', cat: 'crew', tag: 'Crew', desc: 'Meet Foreman Kael, Assayer Vex, and Vaultkeeper Orin with animated 16-bit pixel portraits and station guides.' },
    { syntax: '/panel', cat: 'crew', tag: 'Panel', desc: 'Private button-and-menu control panel for mining, satchel, furnace, and vault. Only its owner can use it.' },
    { syntax: '/audit-supply', cat: 'crew', tag: 'Manage Server', desc: 'Deferred audit verifying account sums, ledger sums, per-tx zero-sum, reconciliation, and non-mint non-negativity.' },
  ];

  const cmdGrid = document.getElementById('cmd-grid');
  if (cmdGrid) {
    for (const cmd of COMMANDS) {
      const card = document.createElement('article');
      card.className = 'cmd-card';
      card.dataset.category = cmd.cat;

      const head = document.createElement('div');
      head.className = 'cmd-head';
      const syntax = document.createElement('code');
      syntax.className = 'cmd-syntax';
      syntax.textContent = cmd.syntax;
      const tag = document.createElement('span');
      tag.className = 'cmd-tag';
      tag.textContent = cmd.tag;
      head.append(syntax, tag);

      const desc = document.createElement('p');
      desc.className = 'cmd-desc';
      desc.textContent = cmd.desc;

      const copyBtn = document.createElement('button');
      copyBtn.className = 'cmd-copy';
      copyBtn.type = 'button';
      copyBtn.textContent = 'Copy command';
      copyBtn.addEventListener('click', async () => {
        const baseCmd = cmd.syntax.split(' ')[0];
        try {
          await navigator.clipboard.writeText(baseCmd);
          copyBtn.textContent = `Copied ${baseCmd}`;
          setTimeout(() => {
            copyBtn.textContent = 'Copy command';
          }, 1600);
        } catch {
          copyBtn.textContent = baseCmd;
        }
      });

      card.append(head, desc, copyBtn);
      cmdGrid.append(card);
    }
  }

  document.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const filter = btn.getAttribute('data-filter');
      document.querySelectorAll('[data-filter]').forEach((b) => {
        b.setAttribute('aria-pressed', String(b === btn));
      });
      document.querySelectorAll('.cmd-card').forEach((card) => {
        const cat = card.getAttribute('data-category');
        card.toggleAttribute('hidden', filter !== 'all' && cat !== filter);
      });
    });
  });

  // --- Native <dialog> Deploy Modal ---
  const dialog = document.getElementById('deploy-dialog');
  const openBtns = [
    document.getElementById('open-deploy-modal'),
    document.getElementById('hero-deploy-btn'),
  ];
  const closeBtn = document.getElementById('close-deploy-modal');

  openBtns.forEach((b) => {
    b?.addEventListener('click', () => {
      if (dialog && typeof dialog.showModal === 'function') {
        dialog.showModal();
      }
    });
  });
  closeBtn?.addEventListener('click', () => dialog?.close());
  dialog?.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
})();
