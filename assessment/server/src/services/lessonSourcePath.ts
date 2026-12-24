import fs from 'fs';
import path from 'path';

// Never resolve a journal entry against the working directory or search by name.
export function lessonSourcePath(file: string): string {
  if (!path.isAbsolute(file) || file.split(path.sep).includes('..')) return '';
  try {
    if (!fs.statSync(file).isFile()) return '';
    fs.accessSync(file, fs.constants.R_OK);
    return file;
  } catch {
    return '';
  }
}
