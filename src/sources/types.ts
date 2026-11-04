export type Loader = 'fabric' | 'quilt' | 'forge' | 'neoforge';
export type SourceId = 'modrinth' | 'curseforge';
export type JarId = string; // the jar's file name; unique among a folder's top-level files
export type Channel = 'release' | 'all'; // 'all' = release + beta + alpha

export interface JarMetadata { modId: string; displayName: string; version: string; loader: Loader; mcRange: string | null }
export interface ScannedJar {
  id: JarId; fileName: string; size: number; sha1: string; cfFingerprint: number; meta: JarMetadata | null;
  disabled: boolean;        // `.jar.disabled`: present but not loaded by the game
}
export interface Env { minecraft: string; loader: Loader }
export interface DetectedEnv extends Env { mixed: boolean }
export interface Target extends Env { channel: Channel }
export interface GameVersion { version: string; type: 'release' | 'snapshot' | 'alpha' | 'beta'; date: string; major: boolean }

export interface ProjectInfo { source: SourceId; id: string; slug: string; title: string; iconUrl: string | null; pageUrl: string }
export interface FileHash { algo: 'sha512' | 'sha1'; value: string } // lowercase hex
export interface Dependency { projectId: string; slug: string; title: string } // a Modrinth project
export interface BuildRef {
  source: SourceId; id: string; versionNumber: string; fileName: string;
  downloadUrl: string | null;            // null = author disallows third-party downloads (CurseForge)
  size: number; hash: FileHash; gameVersions: string[];
  releaseType: 'release' | 'beta' | 'alpha';
  published: string;                     // ISO 8601
  changelogUrl: string;
  requires: Dependency[];                // required dependencies (Modrinth latest builds only; else [])
}
export interface Identified { project: ProjectInfo; current: BuildRef }
export interface ModSource {
  id: SourceId;
  identify(jars: ScannedJar[]): Promise<Map<JarId, Identified>>;
  latest(identified: Map<JarId, Identified>, target: Target): Promise<Map<JarId, BuildRef | null>>;
}

export type Status = 'update' | 'current' | 'not_ported' | 'unknown';
export interface ResolvedMod {
  jar: ScannedJar; status: Status; source: SourceId | null;
  project: ProjectInfo | null; current: BuildRef | null; latest: BuildRef | null;
  prerelease: boolean;      // latest !== null && latest.releaseType !== 'release'
  duplicate: boolean;
  duplicateKey: string | null;
  duplicateOfEnabled: boolean; // a disabled jar whose mod is also installed enabled
  missingDeps: Dependency[];
}
