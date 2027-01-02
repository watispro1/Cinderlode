import { createLumen } from '@watispro1/lumenkit';
import {
  createMockButtonInteraction,
  createMockClient,
  createMockModalInteraction,
  createMockSelectInteraction,
  createMockSlashInteraction,
  createSilentLogger,
} from '@watispro1/lumenkit/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCinderlodePlugin } from '../../src/plugins/cinderlode-plugin.js';
import { panelCodec } from '../../src/plugins/panel.js';
import { SqliteLedgerStore } from '../../src/storage/sqlite-store.js';

const OWNER = '123456789012345678';
const NOW = 1_800_000_000_000;

describe('/panel', () => {
  let store: SqliteLedgerStore;
  let lumen: ReturnType<typeof createLumen>;
  let seq = 0;

  beforeEach(async () => {
    store = SqliteLedgerStore.open(':memory:');
    lumen = createLumen(createMockClient() as never, { logger: createSilentLogger() });
    await lumen.register(createCinderlodePlugin({ store, nowMs: () => NOW, rngInt: () => 0 }));
  });
  afterEach(() => store.close());

  // The LumenKit mocks lack update/showModal/isFromMessage, so add them here.
  async function send(
    mock: { interaction: object; replies: { method: string; payload: unknown }[] },
    id = `i-${++seq}`,
  ) {
    Object.assign(mock.interaction, {
      id,
      isFromMessage: () => true,
      update: async (payload: unknown) => void mock.replies.push({ method: 'update', payload }),
      showModal: async (payload: unknown) => void mock.replies.push({ method: 'showModal', payload }),
    });
    await lumen.handleInteraction(mock.interaction as never);
    expect(mock.replies).toHaveLength(1);
    return mock.replies[0] as { method: string; payload: any };
  }
  const opts = { guildId: 'g1', userId: OWNER };
  const press = (op: string, id?: string, userId = OWNER) =>
    send(
      createMockButtonInteraction(panelCodec.build({ owner: OWNER, op }), { ...opts, userId }),
      id,
    );
  const submit = (op: string, value: string) =>
    send(createMockModalInteraction(panelCodec.build({ owner: OWNER, op }), { value }, opts));
  const snap = () => store.getUserSnapshot('g1', OWNER, NOW);
  const rowsOf = (payload: any) => payload.components.map((r: any) => r.toJSON().components);

  it('opens privately on the mine tab', async () => {
    const { method, payload } = await send(createMockSlashInteraction('panel', opts));
    expect(method).toBe('reply');
    expect(payload.flags).toBe(64);
    expect(payload.embeds[0].title).toBe('Mine Shaft');
    expect(rowsOf(payload)).toHaveLength(2);
    expect(payload.files.map((f: any) => f.name)).toEqual(['anim_mining_vein.gif']);
  });

  it('mines in place and replaces old attachments', async () => {
    const { method, payload } = await press('mine-1');
    expect(method).toBe('update');
    expect(payload.attachments).toEqual([]);
    expect(payload.embeds).toHaveLength(2);
    expect(payload.embeds[1].title).toContain('Vein Extraction');
    expect(snap().inventory[0]?.quantity).toBe(2n);
  });

  it('does not apply a redelivered click twice', async () => {
    await press('mine-1', 'same');
    const after = snap();
    await press('mine-1', 'same');
    expect(snap()).toEqual(after);
  });

  it('rejects anyone but the owner without changing anything', async () => {
    const before = snap();
    const { method, payload } = await press('mine-1', undefined, '999999999999999999');
    expect(method).toBe('reply');
    expect(payload.flags).toBe(64);
    expect(snap()).toEqual(before);
  });

  it('switches to every tab within Discord row limits', async () => {
    await press('mine-1');
    for (const tab of ['satchel', 'furnace', 'vault', 'mine']) {
      const { payload } = await press(`tab-${tab}`);
      const rows = rowsOf(payload);
      expect(rows.length).toBeLessThanOrEqual(5);
      const ids = rows.flat().map((c: any) => c.custom_id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(id.length).toBeLessThanOrEqual(100);
    }
  });

  it('smelts by menu, popup amount, and smelt all', async () => {
    await press('mine-1'); // 2 copper
    await press('mine-1'); // 4 copper
    const picked = await send(
      createMockSelectInteraction(
        panelCodec.build({ owner: OWNER, op: 'ore' }),
        ['ore_copper'],
        opts,
      ),
    );
    expect(rowsOf(picked.payload)).toHaveLength(3);
    expect((await press('ask-smelt-ore_copper')).method).toBe('showModal');
    await submit('smelt-ore_copper', '1');
    expect(snap().inventory.find((i) => i.itemCode === 'ore_copper')?.quantity).toBe(3n);
    await press('all-ore_copper');
    expect(snap().inventory.find((i) => i.itemCode === 'ore_copper')?.quantity ?? 0n).toBe(0n);
  });

  it('deposits, withdraws, and shows errors on the same message', async () => {
    await press('mine-1');
    const wallet = snap().shdWallet;
    const modal = await press('ask-deposit');
    expect(modal.method).toBe('showModal');
    expect(modal.payload.toJSON().components).toHaveLength(1);
    await submit('deposit', 'all');
    expect(snap().shdBank).toBe(wallet);
    await submit('withdraw', 'all');
    expect(snap().shdWallet).toBe(wallet);
    const bad = await submit('deposit', 'banana');
    expect(bad.method).toBe('update');
    expect(bad.payload.embeds[1].title).toContain('Action Blocked');
  });

  it('shows why an unaffordable upgrade failed', async () => {
    const { payload } = await press('upgrade');
    expect(payload.embeds).toHaveLength(2);
    expect(snap().vaultTier).toBe(1);
  });
});
