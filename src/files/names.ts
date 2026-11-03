/** Prism and MultiMC turn a mod off by renaming `name.jar` to `name.jar.disabled`. */
export const DISABLED_SUFFIX = '.disabled';

function isEnabledJarName(name: string): boolean {
  return name.length > '.jar'.length && name.toLowerCase().endsWith('.jar');
}

export function isDisabledJarName(name: string): boolean {
  return name.toLowerCase().endsWith(DISABLED_SUFFIX) && isEnabledJarName(name.slice(0, -DISABLED_SUFFIX.length));
}

/** A mod jar, enabled (`.jar`) or disabled (`.jar.disabled`). */
export function isModJarName(name: string): boolean {
  return isEnabledJarName(name) || isDisabledJarName(name);
}

/** Both spellings of a mod file name, enabled first. Either one occupies the name. */
export function nameForms(name: string): [string, string] {
  const enabled = isDisabledJarName(name) ? name.slice(0, -DISABLED_SUFFIX.length) : name;
  return [enabled, enabled + DISABLED_SUFFIX];
}

/** isSafeJarName, or a safe jar name with the disabled suffix. */
export function isSafeModFileName(name: string): boolean {
  return isSafeJarName(nameForms(name)[0]);
}

/**
 * A plain top-level `.jar` name that is safe to write, remove or restore: no path
 * separators, NUL or control characters, and no leading dot (so never `.`, `..` or
 * `.lattice-backup`). Upstream names must pass this, so they never arrive disabled.
 */
export function isSafeJarName(name: string): boolean {
  return isEnabledJarName(name) && !name.startsWith('.') && !/[/\\\x00-\x1f\x7f]/.test(name);
}
