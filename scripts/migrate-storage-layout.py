#!/usr/bin/env python3
"""Offline migration. Run with the desktop app and both servers stopped."""

import argparse
from contextlib import closing, contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import unicodedata
from uuid import uuid4


STANDARDS_DIRECTORY = "uploads/evaluation-domains/achievement-standards"
DIRECTORIES = {
    "scoring": "uploads/assessment/records/performance",
    "records": "uploads/assessment/records/comments",
    "written-exams": "uploads/assessment/records/written-exams",
    "artifacts": "uploads/assessment/artifacts",
    "submissions": "uploads/assessment/artifacts",
    "criteria": STANDARDS_DIRECTORY,
    "achievement-standards": STANDARDS_DIRECTORY,
    "domain": "uploads/evaluation-domains/domain-sources",
    "lesson-plans": "uploads/evaluation-domains/lesson-plans",
    "activity": "uploads/activity-records/artifacts",
    "assignment-resources": "uploads/evaluation-domains/assignment-resources",
    "assignment-run-resources": "generated/assignment-runs/resources",
    "llm-cache": "cache/llm",
    "assignment-temp": "temp/assignment",
    "temp": "temp",
}

COLUMNS = {
    "assessment": {
        "classes": ("scoring_filepath", "comments_filepath"),
        "artifacts": ("filepath",),
        "written_exam_files": ("filepath",),
        "activity_files": ("filepath",),
        "subject_plan_settings": ("source_filepath", "excel_path", "source_folder"),
        "activity_class_settings": ("source_folder",),
    },
    "assignment": {
        "assignment_resources": ("filepath",),
        "assignment_run_resources": ("filepath",),
        "assignment_artifacts": ("filepath",),
        "assignment_submissions": ("filepath",),
    },
}


def storage_file(root, relative):
    path = root / relative
    if not path.is_relative_to(root) or path.resolve() != path or ".." in Path(relative).parts:
        raise ValueError("A path escapes the storage root or uses a symlink.")
    return path


def fingerprint(path):
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def fsync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def save_journal(backup, journal):
    pending = backup / "journal.pending"
    with pending.open("w", encoding="utf-8") as file:
        json.dump(journal, file, ensure_ascii=False, indent=2)
        file.flush()
        os.fsync(file.fileno())
    pending.replace(backup / "journal.json")
    fsync_directory(backup)


def copy_verified(source, target, digest):
    target.parent.mkdir(parents=True, exist_ok=True)
    with source.open("rb") as infile, target.open("xb") as outfile:
        shutil.copyfileobj(infile, outfile)
        shutil.copystat(source, target)
        outfile.flush()
        os.fsync(outfile.fileno())
    if fingerprint(target) != digest:
        raise ValueError("File content changed during copying.")


def db_path(root, name):
    return storage_file(root, f"data/{name}.db")


def require_offline(root, names):
    databases = [str(db_path(root, name)) for name in names]
    if not all(Path(database).is_file() for database in databases):
        raise ValueError("The database files required for this operation must exist under data/.")
    sidecars = [database + suffix for database in databases for suffix in ("-wal", "-shm")]
    opened = subprocess.run(
        ["lsof", "-t", *databases, *(path for path in sidecars if Path(path).exists())],
        capture_output=True, text=True, check=False,
    )
    if opened.stdout.strip():
        raise ValueError("A process has a database open. Quit the app and both servers.")
    if opened.returncode != 1 or opened.stderr.strip():
        raise ValueError("Could not verify that the databases are closed with lsof.")


@contextmanager
def migration_lock(root):
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


@contextmanager
def database(root, mode, names=COLUMNS):
    assessment = db_path(root, "assessment").as_uri()
    with closing(sqlite3.connect(f"{assessment}?mode={mode}", uri=True, timeout=0)) as db:
        if "assignment" in names:
            assignment = db_path(root, "assignment").as_uri()
            db.execute("ATTACH DATABASE ? AS assignment", (f"{assignment}?mode={mode}",))
        db.row_factory = sqlite3.Row
        yield db


def schema(name):
    return "main" if name == "assessment" else name


def mapped_path(relative, directory_map=DIRECTORIES):
    parts = relative.parts
    if len(parts) < 2 or parts[0] != "uploads" or parts[1] not in directory_map:
        return None
    kind, *tail = parts[1:]
    if kind in ("artifacts", "submissions") and len(tail) == 7:
        for i in (3, 4, 5):
            value = unicodedata.normalize("NFC", tail[i])
            value = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", value)
            value = re.sub(r"\s+", " ", value).strip()
            tail[i] = "_" if value in ("", ".", "..") else value
    return Path(directory_map[kind], *tail)


def path_key(path):
    return unicodedata.normalize("NFC", path.as_posix()).casefold()


def collect_files(root, directory_map=DIRECTORIES):
    files, names, destinations = {}, {}, set()
    old_dirs = []
    for name in directory_map:
        old = storage_file(root, f"uploads/{name}")
        if not old.exists():
            continue
        if not old.is_dir():
            raise ValueError(f"Expected uploads/{name} to be a directory.")
        old_dirs.append(old.relative_to(root).as_posix())
        for source in sorted(old.rglob("*")):
            relative = source.relative_to(root)
            storage_file(root, relative)
            if source.is_dir():
                continue
            if not source.is_file():
                raise ValueError("Migration only supports regular files.")
            target = mapped_path(relative, directory_map)
            if path_key(relative) in names:
                raise ValueError("Two source files differ only in case or Unicode normalization.")
            while path_key(target) in destinations or storage_file(root, target).exists():
                if name not in ("artifacts", "submissions"):
                    raise ValueError(f"A destination in {directory_map[name]} is already occupied.")
                # Preserve both files and let each database row point to its own path.
                basename = target.name
                while len(basename.encode("utf-8")) > 200:
                    basename = basename[1:]
                target = target.with_name(f"{uuid4().hex}_{basename}")
            names[path_key(relative)] = relative
            destinations.add(path_key(target))
            files[relative] = {"source": relative.as_posix(), "target": target.as_posix(), "sha256": fingerprint(source)}
    return files, names, old_dirs


def stored_relative(root, value, external_link):
    if not value:
        return None
    path = Path(value)
    if path.is_absolute():
        if path.is_relative_to(root):
            return path.relative_to(root)
        if external_link:
            return None
        # Older assessment versions rebased absolute upload paths onto this root.
        if "uploads" in path.parts:
            return Path(*path.parts[path.parts.index("uploads"):])
        raise ValueError("A managed database file points outside the storage root.")
    return path


def collect_updates(root, db, files, names, allow_missing):
    updates, missing = [], []
    for name, tables in COLUMNS.items():
        for table, columns in tables.items():
            qualified = f"{schema(name)}.{table}"
            available = {row["name"] for row in db.execute(f"PRAGMA {schema(name)}.table_info({table})")}
            for column in columns:
                if column not in available:
                    continue
                rows = db.execute(f"SELECT rowid AS key, {column} AS value FROM {qualified} WHERE {column} != ''")
                for row in rows:
                    value = row["value"]
                    relative = stored_relative(root, value, column in ("excel_path", "source_folder"))
                    if relative is None:
                        continue
                    source = names.get(path_key(relative), relative)
                    target = files[source]["target"] if source in files else mapped_path(relative)
                    if target is None:
                        continue
                    storage_file(root, relative)
                    storage_file(root, target)
                    if source not in files:
                        old = storage_file(root, relative)
                        if not (column == "source_folder" and old.is_dir()):
                            missing.append(f"{name}.{table}.{column} row {row['key']}")
                    updates.append([name, table, column, row["key"], value, Path(target).as_posix()])
    if missing:
        print(f"Missing files referenced by {len(missing)} rows: {', '.join(missing[:20])}", flush=True)
        if not allow_missing:
            raise ValueError("Review missing references before proceeding. --allow-missing preserves their rows.")
    return updates


def collect_category_repairs(root, db):
    files, updates = [], []
    standards = Path(DIRECTORIES["criteria"])
    domains = Path(DIRECTORIES["domain"])
    performance = Path(DIRECTORIES["scoring"])
    comments = Path(DIRECTORIES["records"])

    def add_file(source, directory):
        target = storage_file(root, directory / source.name)
        if target.exists():
            raise ValueError(f"A category repair destination in {directory} is already occupied.")
        relative = target.relative_to(root).as_posix()
        files.append({"source": source.relative_to(root).as_posix(), "target": relative, "sha256": fingerprint(source)})
        return relative

    def direct_files(directory):
        base = storage_file(root, directory)
        if base.exists():
            for entry in sorted(base.iterdir()):
                storage_file(root, entry.relative_to(root))
                if entry.is_file():
                    yield entry

    def original_names(table):
        return {unicodedata.normalize("NFC", row[0]) for row in db.execute(
            f"SELECT DISTINCT source_filename FROM {table} WHERE source_filename != ''"
        )}

    def matches(filename, names):
        normalized = unicodedata.normalize("NFC", filename)
        return {name for name in names if any(
            normalized == candidate or normalized.endswith("_" + candidate)
            for candidate in (name, name.replace("/", ":"), Path(name).name)
        )}

    standards_names = original_names("achievement_standards")
    domains_names = original_names("subject_domains")
    for source_dir, target_dir, correct_names, other_names in (
        (standards, domains, domains_names, standards_names),
        (domains, standards, standards_names, domains_names),
    ):
        existing_names = {item.name for item in direct_files(target_dir)}
        for source in direct_files(source_dir):
            names = matches(source.name, correct_names)
            if not names or matches(source.name, other_names):
                continue
            if any(matches(filename, names) for filename in existing_names):
                raise ValueError(f"A competing original already exists in {target_dir}.")
            add_file(source, target_dir)

    def references(column):
        by_path = {}
        rows = db.execute(f"SELECT id, {column} FROM classes WHERE {column} != ''")
        for row_id, value in rows:
            path = Path(value)
            if path.is_absolute():
                if not path.is_relative_to(root):
                    continue
                path = path.relative_to(root)
            by_path.setdefault(path_key(path), []).append((row_id, value))
        return by_path

    scoring_refs, comments_refs = references("scoring_filepath"), references("comments_filepath")
    for source in direct_files(performance):
        key = path_key(source.relative_to(root))
        if key in scoring_refs or (key not in comments_refs and "과목세특" not in unicodedata.normalize("NFC", source.name)):
            continue
        target = add_file(source, comments)
        for row_id, before in comments_refs.get(key, ()):
            updates.append(["assessment", "classes", "comments_filepath", row_id, before, target])

    return files, updates


def update_rows(db, updates, reverse=False):
    for name, table, column, key, before, after in updates:
        qualified = f"{schema(name)}.{table}"
        standards_column = name == "assessment" and table == "achievement_standards" and column in ("sort_order", "source_filename")
        if not standards_column and (name not in COLUMNS or column not in COLUMNS[name].get(table, ())):
            raise ValueError("Unexpected database column in the journal.")
        if reverse:
            before, after = after, before
            current = db.execute(f"SELECT {column} FROM {qualified} WHERE rowid = ?", (key,)).fetchone()
            if current is not None and current[0] == after:
                continue
        result = db.execute(
            f"UPDATE {qualified} SET {column} = ? WHERE rowid = ? AND {column} = ?",
            (after, key, before),
        )
        if result.rowcount != 1:
            raise ValueError("A database row no longer matches the migration plan.")


def remove_empty_directories(directory):
    if not directory.is_dir():
        return
    for child in directory.iterdir():
        if child.is_dir() and not child.is_symlink():
            remove_empty_directories(child)
    if not any(directory.iterdir()):
        directory.rmdir()


def restore_files(root, backup, journal):
    files = journal["files"]
    for item in files:
        source = storage_file(root, item["source"])
        target = storage_file(root, item["target"])
        digest = item["sha256"]
        for path in (source, target):
            if path.exists() and (not path.is_file() or fingerprint(path) != digest):
                raise ValueError("A file changed after planning. Use the recovery backup to review it.")
        if not source.exists() and fingerprint(storage_file(backup, "files/" + item["source"])) != digest:
            raise ValueError("The recovery copy failed verification.")
    for item in files:
        source = storage_file(root, item["source"])
        target = storage_file(root, item["target"])
        if not source.exists():
            copy_verified(storage_file(backup, "files/" + item["source"]), source, item["sha256"])
        if target.exists():
            target.unlink()


def rollback(root, backup, journal):
    with database(root, "rw", journal.get("databases", COLUMNS)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        update_rows(db, journal["updates"], reverse=True)
        restore_files(root, backup, journal)
    journal["state"] = "rolled-back"
    save_journal(backup, journal)


def apply_migration(root, backup, journal):
    backup.mkdir(mode=0o700)
    print(f"Recovery backup: {backup}", flush=True)
    names = journal.get("databases", COLUMNS)
    for name in names:
        source = db_path(root, name).as_uri() + "?mode=ro"
        with closing(sqlite3.connect(source, uri=True)) as current, closing(sqlite3.connect(backup / f"{name}.db")) as saved:
            current.backup(saved)
            if saved.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                raise ValueError("A database backup failed verification.")
    for item in journal["files"]:
        copy_verified(
            storage_file(root, item["source"]),
            storage_file(backup, "files/" + item["source"]),
            item["sha256"],
        )
    moving = False
    try:
        with database(root, "rw", names) as db, db:
            db.execute("BEGIN IMMEDIATE")
            update_rows(db, journal["updates"])
            journal["state"] = "applying"
            save_journal(backup, journal)
            moving = True
            for item in journal["files"]:
                source = storage_file(root, item["source"])
                target = storage_file(root, item["target"])
                target.parent.mkdir(parents=True, exist_ok=True)
                os.link(source, target)
                fsync_directory(target.parent)
                if fingerprint(target) != item["sha256"]:
                    raise ValueError("A migrated file failed verification.")
                source.unlink()
                fsync_directory(source.parent)
        for directory in journal["directories"]:
            remove_empty_directories(storage_file(root, directory))
        journal["state"] = "applied"
        save_journal(backup, journal)
    except Exception:
        if moving:
            rollback(root, backup, journal)
        raise


def collect_standards_migration(root):
    old = Path("uploads/achievement-standards")
    inventory, names, directories = collect_files(root, {old.name: STANDARDS_DIRECTORY})
    updates = []
    with database(root, "ro", ["assessment"]) as db:
        for key, before, after in db.execute("""
            SELECT id, sort_order, position FROM (
                SELECT id, sort_order, ROW_NUMBER() OVER (
                    PARTITION BY year, semester, grade, subject ORDER BY code, level, id
                ) - 1 AS position
                FROM achievement_standards
                WHERE code != '' OR content != ''
            ) WHERE sort_order != position
        """):
            updates.append(["assessment", "achievement_standards", "sort_order", key, before, after])
        for key, before in db.execute("SELECT id, source_filename FROM achievement_standards WHERE source_filename != ''"):
            reference = Path(before)
            if reference.is_absolute():
                if not reference.is_relative_to(root):
                    continue
                relative = reference.relative_to(root)
            else:
                relative = reference
            if not relative.is_relative_to(old):
                continue
            item = inventory.get(names.get(path_key(relative)))
            if item is None:
                raise ValueError("A standards source path points to a missing file in the old directory.")
            after = str(root / item["target"]) if reference.is_absolute() else item["target"]
            updates.append(["assessment", "achievement_standards", "source_filename", key, before, after])
    return list(inventory.values()), updates, directories


def migrate(root, args, parser):
    if args.rollback:
        backup = args.rollback.resolve(strict=True)
        with (backup / "journal.json").open(encoding="utf-8") as file:
            journal = json.load(file)
        if journal["root"] != str(root) or journal["state"] not in ("applying", "applied"):
            raise ValueError("The journal cannot be used to roll back this storage root.")
        require_offline(root, journal.get("databases", COLUMNS))
        rollback(root, backup, journal)
        print("Rolled back file and database paths.")
        return
    databases = ["assessment"] if args.repair_categories or args.standards_only else list(COLUMNS)
    require_offline(root, databases)
    if args.standards_only:
        files, updates, directories = collect_standards_migration(root)
    elif args.repair_categories:
        directories = []
        with database(root, "ro", databases) as db:
            files, updates = collect_category_repairs(root, db)
    else:
        inventory, names, directories = collect_files(root)
        with database(root, "ro") as db:
            updates = collect_updates(root, db, inventory, names, args.allow_missing)
        files = list(inventory.values())
    print(f"{len(files)} files and {len(updates)} database paths to migrate.", flush=True)
    if args.apply and (files or updates or directories):
        if args.backup is None:
            parser.error("--apply requires --backup")
        backup = args.backup.resolve()
        if backup.is_relative_to(root):
            parser.error("--backup must be outside storage")
        journal = {"root": str(root), "files": files, "updates": updates, "directories": directories, "databases": databases}
        apply_migration(root, backup, journal)
        print("Migration verified and complete.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("storage", type=Path)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--apply", action="store_true")
    modes.add_argument("--rollback", type=Path, metavar="BACKUP")
    parser.add_argument("--backup", type=Path, help="New directory outside storage, required with --apply.")
    parser.add_argument("--allow-missing", action="store_true", help="Update paths for already-missing files and keep their rows.")
    parser.add_argument("--repair-categories", action="store_true", help="Repair misplaced standards, domains, and comments in the new layout.")
    parser.add_argument("--standards-only", action="store_true", help="Move only achievement standards and normalize their code ordering.")
    args = parser.parse_args()
    if args.repair_categories and args.standards_only:
        parser.error("Choose either --repair-categories or --standards-only.")
    root = args.storage.resolve(strict=True)
    with migration_lock(root):
        migrate(root, args, parser)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, sqlite3.Error) as error:
        raise SystemExit(str(error)) from None
