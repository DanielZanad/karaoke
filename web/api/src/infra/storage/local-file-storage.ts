import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createReadStream } from 'node:fs';
import type { Readable } from 'node:stream';
import {
  access,
  mkdir,
  open,
  readdir,
  rename,
  rmdir,
  stat,
  unlink,
} from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { FileStorage, StoredObject } from '../../app/songs/song.ports.js';

@Injectable()
export class LocalFileStorage implements FileStorage {
  private readonly root: string;

  constructor(config: ConfigService) {
    this.root = resolve(config.get<string>('STORAGE_ROOT', './storage'));
  }

  private resolveKey(key: string): string {
    if (
      !key ||
      isAbsolute(key) ||
      key.includes('\\') ||
      key.split('/').includes('..')
    )
      throw new Error('Invalid storage key');
    const path = resolve(this.root, key);
    if (!path.startsWith(`${this.root}${sep}`))
      throw new Error('Invalid storage key');
    return path;
  }

  /**
   * Writes to a temporary file and renames it into place, so readers never see
   * a partial object. Returns false if the key already exists.
   */
  async write(key: string, contents: Uint8Array): Promise<boolean> {
    const path = this.resolveKey(key);
    if (await this.exists(key)) return false;
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.partial-${randomUUID()}`;
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(contents);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      if (await this.exists(key)) return false;
      await rename(temporary, path);
      return true;
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  async delete(key: string): Promise<void> {
    await unlink(this.resolveKey(key));
  }

  async exists(key: string): Promise<boolean> {
    try {
      await access(this.resolveKey(key));
      return true;
    } catch {
      return false;
    }
  }

  async list(prefix: string): Promise<StoredObject[]> {
    const objects: StoredObject[] = [];
    const walk = async (folder: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(folder, { withFileTypes: true });
      } catch {
        return; // Missing folder: nothing stored there yet.
      }
      for (const entry of entries) {
        const path = join(folder, entry.name);
        if (entry.isDirectory()) await walk(path);
        else if (entry.isFile()) {
          const info = await stat(path).catch(() => null);
          if (info)
            objects.push({
              key: relative(this.root, path).split(sep).join('/'),
              sizeBytes: info.size,
              modifiedAt: info.mtime,
            });
        }
      }
    };
    await walk(this.resolveFolder(prefix));
    return objects;
  }

  async removeEmptyFolders(prefix: string, before: Date): Promise<void> {
    // Depth first, so a folder emptied by removing its children goes too.
    const prune = async (folder: string): Promise<void> => {
      // Read the age first: removing a child folder updates this one's
      // mtime. A recent folder may be about to receive a file (mkdir, write).
      const info = await stat(folder).catch(() => null);
      let entries;
      try {
        entries = await readdir(folder, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries)
        if (entry.isDirectory()) await prune(join(folder, entry.name));
      if (!info || info.mtime >= before) return;
      // rmdir only removes empty folders; a non-empty one just stays.
      await rmdir(folder).catch(() => undefined);
    };
    await prune(this.resolveFolder(prefix));
  }

  private resolveFolder(prefix: string): string {
    return this.resolveKey(prefix.replace(/\/+$/, ''));
  }

  async read(
    key: string,
    range?: { start: number; end: number },
  ): Promise<Readable> {
    const path = this.resolveKey(key);
    await access(path);
    return createReadStream(path, range);
  }
}
