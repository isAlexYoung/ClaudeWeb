import fs from 'node:fs';
import path from 'node:path';

const BACKUP_FILES = /^(?:previous\.(?:jsonlz4|js)|recovery\.(?:jsonlz4|baklz4|js|bak)|upgrade\.(?:jsonlz4|js)-\d+)$/;

/** The graphical browser launcher discards Firefox's restorable tabs before starting a fresh process. */
export function clearFirefoxSessionFiles(profile: string): void {
  if (!fs.lstatSync(profile).isDirectory()) {
    throw new Error('Firefox profile must be a directory.');
  }

  // Firefox 156 also falls back to the legacy, uncompressed session files.
  const backups = path.join(profile, 'sessionstore-backups');
  const backupDirectory = fs.lstatSync(backups, { throwIfNoEntry: false });
  if (backupDirectory && !backupDirectory.isDirectory()) {
    throw new Error('Firefox session backups must be in the profile directory.');
  }

  for (const name of ['sessionstore.jsonlz4', 'sessionstore.js']) {
    fs.rmSync(path.join(profile, name), { force: true });
  }
  if (backupDirectory) {
    for (const name of fs.readdirSync(backups).filter((name) => BACKUP_FILES.test(name))) {
      fs.rmSync(path.join(backups, name), { force: true });
    }
  }
}
