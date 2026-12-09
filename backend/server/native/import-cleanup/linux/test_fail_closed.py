# SPDX-License-Identifier: AGPL-3.0-only
"""Synthetic Linux candidate checks; not destructive-cleanup qualification."""
import json
import errno
import fcntl
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest


def text(value):
    data = os.fsencode(value)
    return struct.pack(">I", len(data)) + data


class FailClosedTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.workspace = tempfile.TemporaryDirectory(
            # Custody rejects group-writable ancestors; do not chmod the harness.
            prefix="writhelm-cleanup-cooperative-", dir="/tmp"
        )
        cls.base = Path(cls.workspace.name)
        cls.binary = cls.base / "cleanup"
        subprocess.run([
            "cc", "-std=c11", "-O2", "-D_FORTIFY_SOURCE=2",
            "-fstack-protector-strong", "-Wall", "-Wextra", "-Werror", "-DWRITHELM_TESTING",
            "-o", str(cls.binary), str(Path(__file__).with_name("main.c")),
        ], check=True)
        cls.production = cls.base / "cleanup-production"
        subprocess.run([
            "cc", "-std=c11", "-O2", "-D_FORTIFY_SOURCE=2",
            "-fstack-protector-strong", "-Wall", "-Wextra", "-Werror",
            "-o", str(cls.production), str(Path(__file__).with_name("main.c")),
        ], check=True)

    @classmethod
    def tearDownClass(cls):
        cls.workspace.cleanup()

    def test_probe_does_not_claim_qualification(self):
        result = subprocess.run(
            [self.binary, "--probe"], capture_output=True, check=True
        )
        self.assertEqual(json.loads(result.stdout)["formatVersion"], 1)
        self.assertNotIn("qualified", json.loads(result.stdout))

    def test_malformed_requests(self):
        for request in (b"", b"WICL", b"\0" * 512):
            with self.subTest(request=request[:8]):
                result = subprocess.run(
                    [self.binary, "--request"], input=request,
                    capture_output=True, check=True,
                )
                self.assertEqual(json.loads(result.stdout)["status"], "INVALID")

    def test_file_lease_does_not_exclude_namespace_replacement(self):
        with tempfile.TemporaryDirectory(dir=self.base) as directory:
            source = Path(directory) / "AGENTS.md"
            replacement = Path(directory) / "replacement"
            source.write_bytes(b"expected")
            replacement.write_bytes(b"concurrent writer")
            with source.open("rb") as leased:
                try:
                    fcntl.fcntl(leased, fcntl.F_SETLEASE, fcntl.F_WRLCK)
                except OSError as error:
                    if error.errno in (errno.EINVAL, errno.EAGAIN, errno.EOPNOTSUPP):
                        self.skipTest(f"filesystem cannot acquire file lease: {error}")
                    raise
                try:
                    # A separate process substitutes the source path while the
                    # original inode remains exclusively leased.
                    subprocess.run([
                        "python3", "-c",
                        "import os,sys; os.replace(sys.argv[1],sys.argv[2])",
                        str(replacement), str(source),
                    ], check=True, timeout=5)
                    self.assertEqual(
                        fcntl.fcntl(leased, fcntl.F_GETLEASE), fcntl.F_WRLCK
                    )
                    self.assertNotEqual(os.fstat(leased.fileno()).st_ino, source.stat().st_ino)
                    self.assertEqual(source.read_bytes(), b"concurrent writer")
                finally:
                    fcntl.fcntl(leased, fcntl.F_SETLEASE, fcntl.F_UNLCK)

    def fixture(self, directory, replacement=False):
        root, custody = Path(directory) / "source", Path(directory) / "custody"
        root.mkdir()
        custody.mkdir(mode=0o700)
        source = root / "AGENTS.md"
        original = b"private prefix\r\nimported rule\r\nprivate suffix\r\n"
        source.write_bytes(original)
        r, c, f = root.stat(), custody.stat(), source.stat()
        remainder = b"private prefix\r\nprivate suffix\r\n" if replacement else b""

        def request(command, token=b"t" * 16, previous=b"\0" * 16):
            fence = command == 1
            before, after = (b"", b"") if fence else (original, remainder)
            return (
                b"WICL\0\0\0\1" + struct.pack(">I", command)
                + text(root) + text(custody)
                + struct.pack(">QQQQ", r.st_dev, r.st_ino, c.st_dev, c.st_ino)
                + token + previous + (b"\0" if fence else b"e") * 16 + b"d" * 32
                + text("" if fence else "AGENTS.md")
                + struct.pack(">QQI", 0 if fence else f.st_dev,
                              0 if fence else f.st_ino, False if fence else replacement)
                + struct.pack(">I", len(before)) + before
                + struct.pack(">I", len(after)) + after
            )

        return source, custody, original, remainder, request

    def call(self, request, stop=None):
        env = dict(os.environ)
        env.pop("WRITHELM_CLEANUP_TEST_STOP", None)
        if stop:
            env["WRITHELM_CLEANUP_TEST_STOP"] = stop
        result = subprocess.run([self.binary, "--request"], input=request,
                                capture_output=True, env=env, timeout=5)
        if stop:
            self.assertEqual(result.returncode, 86, result.stdout + result.stderr)
            return None
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)["status"]

    def test_cleanup_and_replay_preserve_recreated_source(self):
        for replacement in (False, True):
            with self.subTest(replacement=replacement), tempfile.TemporaryDirectory(dir=self.base) as directory:
                source, custody, original, remainder, request = self.fixture(directory, replacement)
                self.assertEqual(self.call(request(1)), "FENCED")
                self.assertEqual(self.call(request(2)), "AFTER")
                if replacement:
                    self.assertEqual(source.read_bytes(), remainder)
                else:
                    self.assertFalse(source.exists())
                originals = list(custody.glob("*/*/before"))
                self.assertEqual(len(originals), 1)
                self.assertEqual(originals[0].read_bytes(), original)
                source.write_bytes(b"new user content")
                self.assertEqual(self.call(request(2)), "AFTER")
                self.assertEqual(source.read_bytes(), b"new user content")

    def test_handoff_preserves_original_and_requires_explicit_recovery(self):
        with tempfile.TemporaryDirectory(dir=self.base) as directory:
            source, custody, original, remainder, request = self.fixture(directory, True)
            self.assertEqual(self.call(request(1)), "FENCED")
            self.call(request(2), "captured")
            retained = next(custody.glob("*/*/request"))
            old_request = retained.read_bytes()
            self.assertEqual(self.call(request(1, b"n" * 16, b"t" * 16)), "FENCED")
            self.assertFalse(source.exists())
            self.assertEqual(self.call(request(4)), "STALE")
            self.assertEqual(self.call(request(2, b"n" * 16, b"t" * 16)), "STALE")
            self.assertFalse(source.exists())
            self.assertEqual(self.call(request(4, b"n" * 16, b"t" * 16)), "AFTER")
            self.assertEqual(source.read_bytes(), remainder)
            self.assertEqual(retained.read_bytes(), old_request)
            self.assertEqual(next(custody.glob("*/*/before")).read_bytes(), original)

    def test_changed_source_is_not_removed(self):
        with tempfile.TemporaryDirectory(dir=self.base) as directory:
            source, _, _, _, request = self.fixture(directory)
            self.assertEqual(self.call(request(1)), "FENCED")
            source.write_bytes(b"changed")
            self.assertEqual(self.call(request(2)), "SOURCE_CHANGED")
            self.assertEqual(source.read_bytes(), b"changed")

    def test_repeated_generation_handoff_keeps_original_pending_intent(self):
        with tempfile.TemporaryDirectory(dir=self.base) as directory:
            source, custody, original, remainder, request = self.fixture(directory, True)
            self.assertEqual(self.call(request(1)), "FENCED")
            self.call(request(2), "captured")
            retained = next(custody.glob("*/*/request")).read_bytes()
            self.assertEqual(self.call(request(1, b"n" * 16, b"t" * 16)), "FENCED")
            self.assertEqual(self.call(request(1, b"z" * 16, b"n" * 16)), "FENCED")
            self.assertFalse(source.exists())
            self.assertEqual(self.call(request(4, b"n" * 16, b"t" * 16)), "STALE")
            self.assertEqual(self.call(request(4, b"z" * 16, b"t" * 16)), "AFTER")
            self.assertEqual(source.read_bytes(), remainder)
            self.assertEqual(next(custody.glob("*/*/request")).read_bytes(), retained)
            self.assertEqual(next(custody.glob("*/*/before")).read_bytes(), original)

    def test_old_generation_cannot_apply(self):
        with tempfile.TemporaryDirectory(dir=self.base) as directory:
            source, _, original, _, request = self.fixture(directory)
            self.assertEqual(self.call(request(1)), "FENCED")
            self.assertEqual(self.call(request(1, b"n" * 16, b"t" * 16)), "FENCED")
            self.assertEqual(self.call(request(2)), "STALE")
            self.assertEqual(source.read_bytes(), original)

    def test_process_interruption_recovery(self):
        for replacement in (False, True):
            for stop in ("retained", "prepared", "captured", "installed", "receipt"):
                with self.subTest(replacement=replacement, stop=stop), tempfile.TemporaryDirectory(dir=self.base) as directory:
                    source, custody, original, remainder, request = self.fixture(directory, replacement)
                    self.assertEqual(self.call(request(1)), "FENCED")
                    self.call(request(2), stop=stop)
                    self.assertEqual(self.call(request(4)), "AFTER")
                    if replacement:
                        self.assertEqual(source.read_bytes(), remainder)
                    else:
                        self.assertFalse(source.exists())
                    self.assertEqual(list(custody.glob("*/*/before"))[0].read_bytes(), original)

    def test_partial_recovery_never_overwrites_new_source(self):
        with tempfile.TemporaryDirectory(dir=self.base) as directory:
            source, _, _, _, request = self.fixture(directory, True)
            self.assertEqual(self.call(request(1)), "FENCED")
            self.call(request(2), stop="captured")
            source.write_bytes(b"outside writer")
            self.assertEqual(self.call(request(4)), "UNKNOWN")
            self.assertEqual(source.read_bytes(), b"outside writer")

    def test_recovery_of_dispatch_without_started_helper(self):
        with tempfile.TemporaryDirectory(dir=self.base) as directory:
            source, _, _, remainder, request = self.fixture(directory, True)
            self.assertEqual(self.call(request(1)), "FENCED")
            # Controller retained dispatch but died before helper creation.
            self.assertEqual(self.call(request(4)), "AFTER")
            self.assertEqual(source.read_bytes(), remainder)
            source.write_bytes(b"recreated")
            self.assertEqual(self.call(request(2)), "AFTER")
            self.assertEqual(source.read_bytes(), b"recreated")

    def test_reused_path_with_equal_bytes_is_not_removed(self):
        with tempfile.TemporaryDirectory(dir=self.base) as directory:
            source, _, original, _, request = self.fixture(directory)
            self.assertEqual(self.call(request(1)), "FENCED")
            source.rename(source.with_name("old"))
            source.write_bytes(original)
            self.assertEqual(self.call(request(2)), "SOURCE_CHANGED")
            self.assertEqual(source.read_bytes(), original)

    def test_symlink_and_hardlink_are_not_removed(self):
        for link in ("symlink", "hardlink"):
            with self.subTest(link=link), tempfile.TemporaryDirectory(dir=self.base) as directory:
                source, _, original, _, request = self.fixture(directory)
                self.assertEqual(self.call(request(1)), "FENCED")
                saved = source.with_name("saved")
                if link == "symlink":
                    source.rename(saved)
                    source.symlink_to(saved)
                else:
                    os.link(source, saved)
                self.assertIn(self.call(request(2)), ("HELD", "SOURCE_CHANGED"))
                self.assertEqual(saved.read_bytes(), original)
                self.assertTrue(source.exists())

    def test_mixed_cleanup_preserves_mode(self):
        with tempfile.TemporaryDirectory(dir=self.base) as directory:
            source, _, _, remainder, request = self.fixture(directory, True)
            source.chmod(0o640)
            self.assertEqual(self.call(request(1)), "FENCED")
            self.assertEqual(self.call(request(2)), "AFTER")
            self.assertEqual(source.stat().st_mode & 0o777, 0o640)
            self.assertEqual(source.read_bytes(), remainder)

    def test_production_ignores_fault_injection_environment(self):
        with tempfile.TemporaryDirectory(dir=self.base) as directory:
            source, _, _, _, request = self.fixture(directory)
            for command, status in ((1, "FENCED"), (2, "AFTER")):
                result = subprocess.run(
                    [self.production, "--request"], input=request(command),
                    capture_output=True, check=True, timeout=5,
                    env={**os.environ, "WRITHELM_CLEANUP_TEST_STOP": "captured"},
                )
                self.assertEqual(json.loads(result.stdout)["status"], status)
            self.assertFalse(source.exists())


if __name__ == "__main__":
    unittest.main()
