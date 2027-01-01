import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectPixelAttachments } from '../../src/discord/gateway-handler.js';
import {
  NPCS,
  PIXEL_ASSETS,
  isNpcId,
  listNpcs,
  pickNpcQuote,
} from '../../src/domain/npcs.js';

describe('Cinderlode pixel art assets & NPC registry', () => {
  it('ships valid non-empty PNG and animated GIF files for every asset in PIXEL_ASSETS', () => {
    const dir = path.resolve(process.cwd(), 'assets', 'pixel');
    for (const file of PIXEL_ASSETS) {
      const fullPath = path.join(dir, file);
      expect(fs.existsSync(fullPath), `Missing pixel asset: ${file}`).toBe(true);
      const buf = fs.readFileSync(fullPath);
      expect(buf.length).toBeGreaterThan(100);
      if (file.endsWith('.gif')) {
        const header = buf.subarray(0, 6).toString('ascii');
        expect(header === 'GIF89a' || header === 'GIF87a').toBe(true);
      } else {
        expect(buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true);
      }
    }
  });

  it('exposes Foreman Kael, Assayer Vex, and Vaultkeeper Orin with deterministic quotes', () => {
    const npcs = listNpcs();
    expect(npcs.map((n) => n.id)).toEqual(['foreman_kael', 'assayer_vex', 'vaultkeeper_orin']);
    expect(isNpcId('foreman_kael')).toBe(true);
    expect(isNpcId('unknown_npc')).toBe(false);
    expect(pickNpcQuote('assayer_vex', 0)).toBe(NPCS.assayer_vex.quotes[0]);
    expect(pickNpcQuote('vaultkeeper_orin', -1).length).toBeGreaterThan(0);
  });

  it('resolves valid attachment:// pixel assets and blocks path traversal', () => {
    const files = collectPixelAttachments([
      {
        thumbnail: { url: 'attachment://anim_mining_vein.gif' },
        image: { url: 'attachment://../package.json' },
      },
    ]);
    expect(files).toHaveLength(1);
    expect(files[0]!.name).toBe('anim_mining_vein.gif');
  });
});
