"""Run with python3 scripts/test-migrate-storage-layout.py."""

from contextlib import closing
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest


class StorageMigrationTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve() / "storage"
        self.backup = self.root.parent / "backup"
        (self.root / "data").mkdir(parents=True)
        self.artifact_tail = "2026/2/1/정보/1/프로젝트/report.txt"
        self.teacher = "uploads/artifacts/" + self.artifact_tail
        self.student = "uploads/submissions/" + self.artifact_tail
        self.external = str(self.root.parent / "uploads" / "lesson-plans" / "linked.txt")
        self.files = {
            self.teacher: b"teacher file",
            self.student: b"student file",
            "uploads/scoring/score.txt": b"score source",
            "uploads/criteria/123_standard.txt": b"standard source",
            "uploads/domain/123_domain.txt": b"domain source",
            "uploads/lesson-plans/plan.txt": b"plan source",
            "uploads/assignment-resources/local.txt": b"teacher resource",
            "uploads/assignment-resources/github.txt": b"github resource",
            "uploads/assignment-run-resources/123/resource.txt": b"snapshot",
            "uploads/llm-cache/pdf-images/image.txt": b"cache",
            "uploads/assignment-temp/staged.txt": b"temporary",
        }
        for name, contents in self.files.items():
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(contents)
        self.sql("assessment", "CREATE TABLE classes (id INTEGER PRIMARY KEY, scoring_filepath TEXT)")
        self.sql("assessment", "INSERT INTO classes VALUES (1, ?)", ("/old/root/uploads/scoring/score.txt",))
        self.sql("assessment", "CREATE TABLE subject_plan_settings (source_filepath TEXT, excel_path TEXT)")
        self.sql("assessment", "INSERT INTO subject_plan_settings VALUES (?, ?)", ("uploads/lesson-plans/plan.txt", self.external))
        self.sql("assignment", "CREATE TABLE assignment_artifacts (filepath TEXT, domain TEXT)")
        self.sql("assignment", "INSERT INTO assignment_artifacts VALUES (?, '프로젝트')", (self.teacher,))
        self.sql("assignment", "CREATE TABLE assignment_submissions (filepath TEXT, status TEXT)")
        self.sql("assignment", "INSERT INTO assignment_submissions VALUES (?, 'accepted')", (self.student,))

    def sql(self, db, query, args=()):
        with closing(sqlite3.connect(self.root / "data" / f"{db}.db")) as connection, connection:
            return connection.execute(query, args).fetchall()

    def migrate(self, *args, success=True):
        result = subprocess.run(
            [sys.executable, str(Path(__file__).with_name("migrate-storage-layout.py")), str(self.root), *args],
            capture_output=True, text=True, check=False,
        )
        if success:
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0)
        return result.stdout + result.stderr

    def test_plan_apply_then_rollback(self):
        self.assertIn("11 files and 4 database paths", self.migrate())
        self.assertTrue((self.root / self.teacher).exists())
        self.assertIn("Migration verified", self.migrate("--apply", "--backup", str(self.backup)))
        self.assertIn("0 files and 0 database paths", self.migrate())
        self.assertEqual(self.sql("assessment", "SELECT scoring_filepath FROM classes"), [("uploads/assessment/records/performance/score.txt",)])
        self.assertEqual(self.sql("assessment", "SELECT excel_path FROM subject_plan_settings"), [(self.external,)])
        teacher, domain = self.sql("assignment", "SELECT * FROM assignment_artifacts")[0]
        student, status = self.sql("assignment", "SELECT * FROM assignment_submissions")[0]
        self.assertNotEqual(teacher, student)
        self.assertEqual(Path(teacher).parent, Path(student).parent)
        self.assertEqual(Path(student).parent, Path("uploads/assessment/artifacts") / Path(self.artifact_tail).parent)
        self.assertEqual(domain, "프로젝트")
        self.assertEqual(status, "accepted")
        self.assertEqual((self.root / teacher).read_bytes(), self.files[self.teacher])
        self.assertEqual((self.root / student).read_bytes(), self.files[self.student])
        self.assertEqual((self.root / "uploads/evaluation-domains/achievement-standards/123_standard.txt").read_bytes(), b"standard source")
        self.assertEqual((self.root / "uploads/evaluation-domains/assignment-resources/github.txt").read_bytes(), b"github resource")
        self.assertEqual((self.root / "generated/assignment-runs/resources/123/resource.txt").read_bytes(), b"snapshot")
        self.assertEqual((self.root / "cache/llm/pdf-images/image.txt").read_bytes(), b"cache")
        self.assertEqual((self.root / "temp/assignment/staged.txt").read_bytes(), b"temporary")
        self.assertTrue((self.backup / "assessment.db").is_file())
        self.assertTrue((self.backup / "assignment.db").is_file())

        self.migrate("--rollback", str(self.backup))
        self.assertEqual(self.sql("assignment", "SELECT filepath FROM assignment_submissions"), [(self.student,)])
        for name, contents in self.files.items():
            self.assertEqual((self.root / name).read_bytes(), contents)
        self.assertFalse((self.root / teacher).exists())
        self.assertFalse((self.root / student).exists())

    def test_missing_reference_stops_before_backup_or_moves(self):
        (self.root / self.student).unlink()
        result = self.migrate("--apply", "--backup", str(self.backup), success=False)
        self.assertIn("assignment.assignment_submissions.filepath", result)
        self.assertFalse(self.backup.exists())
        self.assertTrue((self.root / self.teacher).exists())

    def test_category_repair_uses_database_references(self):
        self.sql("assessment", "ALTER TABLE classes ADD COLUMN comments_filepath TEXT")
        self.sql("assessment", "CREATE TABLE achievement_standards (source_filename TEXT)")
        self.sql("assessment", "CREATE TABLE subject_domains (source_filename TEXT)")
        self.sql("assessment", "INSERT INTO achievement_standards VALUES ('standard.txt')")
        self.sql("assessment", "INSERT INTO subject_domains VALUES ('domain.txt'), ('misplaced-domain.txt')")
        self.migrate("--apply", "--backup", str(self.backup))
        correct_domain = self.root / "uploads/evaluation-domains/domain-sources/123_domain.txt"
        standards = self.root / "uploads/evaluation-domains/achievement-standards"
        relative_comments = "uploads/assessment/records/performance/123_과목세특.txt"
        misfiled_comments = self.root / relative_comments
        misfiled_comments.write_bytes(b"comments")
        self.sql("assessment", "UPDATE classes SET comments_filepath = ?", (relative_comments,))
        misfiled_domain = standards / "124_misplaced-domain.txt"
        misfiled_domain.write_bytes(b"misplaced domain")

        repair_backup = self.root.parent / "repair"
        self.assertIn("2 files and 1 database paths", self.migrate("--repair-categories"))
        self.migrate("--repair-categories", "--apply", "--backup", str(repair_backup))
        self.assertTrue(correct_domain.is_file())
        self.assertFalse(misfiled_domain.exists())
        self.assertTrue((correct_domain.parent / misfiled_domain.name).is_file())
        self.assertFalse(misfiled_comments.exists())
        self.assertEqual(self.sql("assessment", "SELECT comments_filepath FROM classes"), [
            ("uploads/assessment/records/comments/123_과목세특.txt",)
        ])
        self.assertFalse((repair_backup / "assignment.db").exists())
        self.migrate("--rollback", str(repair_backup))
        self.assertTrue(misfiled_comments.is_file())
        self.assertTrue(misfiled_domain.is_file())
        self.assertEqual(self.sql("assessment", "SELECT comments_filepath FROM classes"), [(relative_comments,)])

    def test_standards_only_moves_sources_reorders_codes_and_rolls_back(self):
        old = "uploads/achievement-standards/original.xlsx"
        new = "uploads/evaluation-domains/achievement-standards/original.xlsx"
        (self.root / old).parent.mkdir()
        (self.root / old).write_bytes(b"standards")
        self.sql("assessment", """CREATE TABLE achievement_standards (
            id INTEGER PRIMARY KEY, year INTEGER, semester INTEGER, grade INTEGER, subject TEXT,
            code TEXT, content TEXT, level TEXT, sort_order INTEGER, source_filename TEXT
        )""")
        self.sql("assessment", """INSERT INTO achievement_standards VALUES
            (1, 2026, 2, 1, '테스트', '[코드02]', '기준 2', 'A', 0, ?),
            (2, 2026, 2, 1, '테스트', '[코드01]', '기준 1', 'A', 1, 'original.xlsx')
        """, (str(self.root / old),))
        rows = "SELECT sort_order, source_filename FROM achievement_standards ORDER BY id"
        self.assertIn("1 files and 3 database paths", self.migrate("--standards-only"))
        self.migrate("--standards-only", "--apply", "--backup", str(self.backup))
        self.assertEqual((self.root / new).read_bytes(), b"standards")
        self.assertFalse((self.root / old).exists())
        self.assertTrue((self.root / self.teacher).exists())
        self.assertEqual(self.sql("assessment", rows), [(1, str(self.root / new)), (0, "original.xlsx")])
        self.assertFalse((self.backup / "assignment.db").exists())
        self.migrate("--rollback", str(self.backup))
        self.assertEqual((self.root / old).read_bytes(), b"standards")
        self.assertEqual(self.sql("assessment", rows), [(0, str(self.root / old)), (1, "original.xlsx")])


if __name__ == "__main__":
    unittest.main()
