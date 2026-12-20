import { execFileSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

function clearMacAcl(path: string): void {
  // An inherited macOS ACL can grant access even when the POSIX mode is private.
  if (process.platform === "darwin") execFileSync("/bin/chmod", ["-h", "-N", resolve(path)]);
}

function restrictStateFile(path: string, clearAcl: boolean): void {
  // Opening and closing another descriptor could release this process's SQLite locks.
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.geteuid?.())
    throw new Error(`ReviewBuddy state needs an owner-controlled regular file: ${path}`);
  if ((stat.mode & 0o7777) !== 0o600) chmodSync(path, 0o600);
  if (clearAcl) clearMacAcl(path);
}

export function protectDatabaseFiles(file: string): void {
  const directory = dirname(file);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const fd = openSync(directory, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (stat.uid !== process.geteuid?.())
      throw new Error(`ReviewBuddy state directory must be owned by the current account: ${directory}`);
    if ((stat.mode & 0o7777) !== 0o700) fchmodSync(fd, 0o700);
    clearMacAcl(directory);
  } finally {
    closeSync(fd);
  }
  try {
    closeSync(openSync(file, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  restrictStateFile(file, true);
  protectDatabaseSidecars(file, true);
}

export function protectDatabaseSidecars(file: string, clearAcl = false): void {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    try {
      const path = file + suffix;
      if (lstatSync(path, { throwIfNoEntry: false })) restrictStateFile(path, clearAcl);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
