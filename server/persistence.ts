import fs from 'node:fs';
import path from 'node:path';
import type { FileRecord } from '../src/types.ts';
import { HAS_KV, KV_FILE_PREFIX } from './config.ts';
import { kvGetString, loadDb, loadFileBlob, persistDb, saveFileBlob } from './db.ts';
import { HAS_SUPABASE } from './supabase.ts';
import { broadcastRealtimeUpdate, warmStartupCache } from './realtime.ts';
import type { DatabaseSchema } from './types.ts';
import { safeResolveStoragePath } from './utils.ts';

// ============================================================================
// LOCAL PERSISTENCE & FILE RESOLUTION LAYER (SQLite + Local Storage + Optional KV)
// ============================================================================
export async function saveDb(
  db: DatabaseSchema,
  options?: { skipTimestampUpdate?: boolean; broadcast?: boolean }
): Promise<boolean> {
  await persistDb(db, { skipTimestampUpdate: options?.skipTimestampUpdate });

  if (options?.broadcast !== false) {
    broadcastRealtimeUpdate(loadDb(), 'local');
  }
  setImmediate(() => {
    warmStartupCache();
  });
  return true;
}

export async function resolveFileBuffer(file: FileRecord): Promise<Buffer | null> {
  try {
    const absPath = safeResolveStoragePath(file.folderPath, `${file.fileId}_${file.originalName}`);
    if (fs.existsSync(absPath)) {
      const localBuf = fs.readFileSync(absPath);
      if (localBuf.length > 0) {
        return localBuf;
      }
    }

    const storedBlob = await loadFileBlob(file.fileId);
    if (storedBlob && storedBlob.length > 0) {
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, storedBlob);
      return storedBlob;
    }

    if (HAS_KV) {
      const b64 = await kvGetString(`${KV_FILE_PREFIX}${file.fileId}`);
      if (b64) {
        const buf = Buffer.from(b64, 'base64');
        if (buf.length > 0) {
          fs.mkdirSync(path.dirname(absPath), { recursive: true });
          fs.writeFileSync(absPath, buf);
          await saveFileBlob(file.fileId, buf);
          return buf;
        }
      }
    }

    return null;
  } catch {
    if (HAS_SUPABASE) throw new Error(`ไม่สามารถอ่านไฟล์ ${file.fileId} จาก storage ได้`);
    return null;
  }
}
