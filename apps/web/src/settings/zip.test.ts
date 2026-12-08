import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { crc32, zip } from './zip.js';

describe('zip', () => {
  it('computes CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
  it('writes an archive that unzip/python can read', () => {
    const bytes = zip([
      { name: 'Inbox.csv', data: 'TYPE,CONTENT\ntask,Buy milk\n' },
      { name: 'Café/Work.csv', data: 'é' },
    ]);
    const dir = mkdtempSync(path.join(tmpdir(), 'zip-'));
    const file = path.join(dir, 'x.zip');
    writeFileSync(file, bytes);
    const out = execFileSync('python3', [
      '-c',
      'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print([(i.filename, z.read(i).decode()) for i in z.infolist()])',
      file,
    ]).toString();
    expect(out.trim()).toBe("[('Inbox.csv', 'TYPE,CONTENT\\ntask,Buy milk\\n'), ('Café/Work.csv', 'é')]");
  });
});
