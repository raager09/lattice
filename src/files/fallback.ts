import { isModJarName, ReadOnlyFolderError, type FolderAccess } from './index.ts';

function relativePath(file: File): string {
  return (file as File & { webkitRelativePath?: string }).webkitRelativePath ?? '';
}

/** Dropped files have no relative path; picked folders are `<folder>/<file>`. */
function isTopLevel(file: File): boolean {
  const path = relativePath(file);
  return path === '' || path.split('/').length === 2;
}

/** Read-only folder built from an `<input webkitdirectory>` or dropped files. */
export function createFallbackFolder(files: File[], name: string): FolderAccess {
  const readOnly = async (): Promise<never> => {
    throw new ReadOnlyFolderError();
  };
  return {
    name,
    writable: false,
    listJars: async () => files.filter((f) => isTopLevel(f) && isModJarName(f.name)),
    read: readOnly,
    write: readOnly,
    remove: readOnly,
    list: readOnly,
    ensurePermission: async () => true,
  };
}
