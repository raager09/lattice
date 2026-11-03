import { useState, type CSSProperties } from 'react';
import type { ResolvedMod, Status } from '../sources/types.ts';
import styles from './ModRow.module.css';
import { statusClass } from './wave.ts';

const STATUS_LABEL: Record<Status, string> = { update: 'Update', current: 'Current', not_ported: 'Not ported', unknown: 'Unknown' };
const PROGRESS_LABEL: Record<Exclude<RowProgress, 'done'>, string> = { queued: 'Queued', downloading: 'Downloading…', failed: 'Failed' };
const PROGRESS_CLASS: Record<RowProgress, 'up' | 'np' | 'ok'> = { queued: 'ok', downloading: 'up', done: 'up', failed: 'np' };
const SOURCE_LABEL = { modrinth: 'Modrinth', curseforge: 'CurseForge' } as const;
const TILE_COLORS = [
  ['#1e3a2a', '#6fbf4a'], ['#2a2140', '#c4b5fd'], ['#1f2937', '#93c5fd'], ['#3a2a14', '#fdba74'], ['#14283a', '#7dd3fc'],
] as const;

export function modName(m: ResolvedMod): string {
  return m.project?.title ?? m.jar.meta?.displayName ?? m.jar.fileName;
}

export function isSelectable(m: ResolvedMod): boolean {
  return m.status === 'update' && m.latest !== null && m.latest.downloadUrl !== null;
}

function Icon({ name, url }: { name: string; url: string | null }) {
  const [failed, setFailed] = useState(false);
  if (url !== null && !failed) {
    return <img className={styles.ico} src={url} width={22} height={22} loading="lazy" alt="" onError={() => setFailed(true)} />;
  }
  const letter = name.trim().charAt(0).toUpperCase();
  const [bg, fg] = TILE_COLORS[(letter.codePointAt(0) ?? 0) % TILE_COLORS.length];
  return (
    <span className={styles.ico} data-testid="tile" aria-hidden="true" style={{ background: bg, color: fg }}>
      {letter}
    </span>
  );
}

/** Where a planned jar is in an update run: not started, downloading, finished or failed. */
export type RowProgress = 'queued' | 'downloading' | 'done' | 'failed';

export interface ModRowProps {
  mod: ResolvedMod;
  selected: boolean;
  /** Locks the checkbox (outside the review phase). */
  locked: boolean;
  /** The plan will disable this jar. */
  disabling: boolean;
  /** This jar is the kept copy of its duplicate pair. */
  kept: boolean;
  /** Set while this jar is part of an update run (updating and done). */
  progress: RowProgress | null;
  delayMs: number;
  onToggle(id: string): void;
  onKeep(key: string, id: string): void;
  /** Offered on a failed row when the update can be retried. */
  onRetry: ((id: string) => void) | null;
}

/** A CurseForge update whose author disallows third-party downloads: it can only be fetched on CurseForge. */
function needsManualDownload(m: ResolvedMod): boolean {
  return m.status === 'update' && m.source === 'curseforge' && m.latest !== null && m.latest.downloadUrl === null;
}

export function ModRow({ mod, selected, locked, disabling, kept, progress, delayMs, onToggle, onKeep, onRetry }: ModRowProps) {
  const name = modName(mod);
  const version = mod.current?.versionNumber ?? mod.jar.meta?.version ?? null;
  const notes: string[] = [];
  if (mod.duplicateOfEnabled) notes.push('Also installed enabled');
  if (mod.missingDeps.length > 0) notes.push(`Requires ${mod.missingDeps.map((d) => d.title).join(', ')}`);
  if (disabling && progress === null) notes.push('Will be disabled');
  const statusLabel = progress === null ? STATUS_LABEL[mod.status]
    : progress === 'done' ? (disabling ? 'Disabled' : 'Updated')
    : PROGRESS_LABEL[progress];
  const statusTone = progress === null ? statusClass(mod.status) : disabling && progress === 'done' ? 'ok' : PROGRESS_CLASS[progress];

  return (
    <div
      className={styles.row}
      data-row
      data-status={statusClass(mod.status)}
      data-progress={progress ?? undefined}
      style={{ '--d': `${delayMs}ms` } as CSSProperties}>
      <input
        type="checkbox"
        className={styles.check}
        aria-label={`Update ${name}`}
        checked={selected}
        disabled={locked || !isSelectable(mod)}
        onChange={() => onToggle(mod.jar.id)}
      />
      <div className={styles.name}>
        <Icon name={name} url={mod.project?.iconUrl ?? null} />
        <div className={styles.text}>
          <div className={styles.title}>
            <span className={styles.label} translate="no">{name}</span>
            {mod.prerelease && mod.latest && (
              <span className={styles.badge}>{mod.latest.releaseType === 'beta' ? 'Beta' : 'Alpha'}</span>
            )}
            {mod.jar.disabled && <span className={styles.badge}>Disabled</span>}
            {mod.duplicate && <span className={styles.badge}>Duplicate</span>}
          </div>
          {(mod.duplicate || mod.jar.disabled) && <div className={styles.file} translate="no">{mod.jar.fileName}</div>}
          {notes.length > 0 && <div className={styles.note}>{notes.join(' · ')}</div>}
        </div>
      </div>
      <span className={styles.ver} data-testid="versions">
        {mod.status === 'update' && mod.current && mod.latest ? (
          <>{mod.current.versionNumber} <span className={styles.ar}>→</span> <span className={styles.to}>{mod.latest.versionNumber}</span></>
        ) : version}
      </span>
      <span className={styles.src}>{mod.source ? SOURCE_LABEL[mod.source] : ''}</span>
      <span className={`${styles.st} ${styles[statusTone]} ${progress === 'downloading' ? styles.busy : ''}`}>{statusLabel}</span>
      <span className={styles.actions}>
        {progress === 'failed' && onRetry && (
          <button type="button" className={styles.retry} onClick={() => onRetry(mod.jar.id)}>
            Retry<span className={styles.sr}> {name}</span>
          </button>
        )}
        {mod.duplicate && mod.duplicateKey !== null && (
          <button type="button" className={styles.keep} aria-label={`Keep This One: ${mod.jar.fileName}`} aria-pressed={kept} onClick={() => onKeep(mod.duplicateKey!, mod.jar.id)}>
            Keep This One
          </button>
        )}
        {needsManualDownload(mod) && mod.project && (
          <a className={styles.link} href={mod.project.pageUrl} target="_blank" rel="noreferrer">
            Open on CurseForge<span className={styles.sr}> for {name}</span>
          </a>
        )}
        {mod.latest && (
          <a className={styles.link} href={mod.latest.changelogUrl} target="_blank" rel="noreferrer">
            Changelog<span className={styles.sr}> for {name}</span>
          </a>
        )}
      </span>
    </div>
  );
}
