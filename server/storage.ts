import { createClient } from "@supabase/supabase-js";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";

/** Where photos and ID-card PDFs are kept, by key (for example "photos/AMDG-0001-1734321000.jpg"). */
export interface FileStore {
  put(key: string, data: Uint8Array, mime: string): Promise<void>;
  /** The file, or null when there is no such key. */
  get(key: string): Promise<Uint8Array | null>;
  remove(key: string): Promise<void>;
  /** Makes sure the place to keep files exists (the Storage bucket). */
  init?(): Promise<void>;
}

/** Supabase Storage, through the service-role key. The bucket must be private. */
export class SupabaseStore implements FileStore {
  private readonly client;
  constructor(
    url: string,
    serviceKey: string,
    private readonly bucket: string,
  ) {
    this.client = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  }

  /** Creates the private bucket if it is not there yet. */
  async init(): Promise<void> {
    const { error } = await this.client.storage.createBucket(this.bucket, { public: false });
    if (error && !/already exists|duplicate/i.test(error.message)) {
      throw new Error(`Could not create the "${this.bucket}" Storage bucket: ${error.message}`);
    }
  }

  async put(key: string, data: Uint8Array, mime: string): Promise<void> {
    const { error } = await this.client.storage.from(this.bucket).upload(key, data, { contentType: mime, upsert: true });
    if (error) throw new Error(`Could not save the file: ${error.message}`);
  }

  async get(key: string): Promise<Uint8Array | null> {
    const { data, error } = await this.client.storage.from(this.bucket).download(key);
    if (error || !data) return null;
    return new Uint8Array(await data.arrayBuffer());
  }

  async remove(key: string): Promise<void> {
    await this.client.storage.from(this.bucket).remove([key]);
  }
}

/** A local folder, for local work. */
export class LocalDirStore implements FileStore {
  constructor(private readonly dir: string) {}

  private path(key: string): string {
    const safe = normalize(key).replace(/^(\.\.[/\\])+/, "");
    return join(this.dir, safe);
  }

  async put(key: string, data: Uint8Array): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data);
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await readFile(this.path(key)));
    } catch {
      return null;
    }
  }

  async remove(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }
}

/** In memory, for tests. */
export class MemoryStore implements FileStore {
  readonly files = new Map<string, { data: Uint8Array; mime: string }>();

  async put(key: string, data: Uint8Array, mime: string): Promise<void> {
    this.files.set(key, { data, mime });
  }
  async get(key: string): Promise<Uint8Array | null> {
    return this.files.get(key)?.data ?? null;
  }
  async remove(key: string): Promise<void> {
    this.files.delete(key);
  }
}
