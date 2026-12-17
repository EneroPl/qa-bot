import io
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import Mock, patch

import rollout as bot


class Rollout(unittest.TestCase):
    old = 'a'*40
    new = 'b'*40

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.previous = root/self.old
        self.target = root/self.new
        self.previous.mkdir()
        self.target.mkdir()
        self.switch = Mock()
        self.head = Mock(return_value=self.new)
        self.prepare = Mock(return_value=self.target)
        self.probe = Mock()
        patches = patch.multiple(bot, ROOT=root, RELEASES=root, CURRENT=self.previous,
                                 head=self.head, prepare=self.prepare, switch=self.switch,
                                 probe=self.probe)
        patches.start()
        self.addCleanup(patches.stop)

    def test_only_a_single_deploy_command(self):
        self.assertEqual(bot.parse_request('deploy '+self.new), self.new)
        for bad in ('', 'sh', 'deploy main', 'deploy '+self.new+'\n', 'deploy '+self.new+' extra'):
            with self.assertRaises(ValueError):
                bot.parse_request(bad)

    def test_older_job_skips(self):
        self.head.return_value = self.old
        self.assertEqual(bot.rollout(self.new), 'superseded')
        self.prepare.assert_not_called()
        self.switch.assert_not_called()

    def test_push_during_build_keeps_current_process(self):
        self.head.side_effect = [self.new, 'c'*40]
        self.assertEqual(bot.rollout(self.new), 'superseded')
        self.switch.assert_not_called()

    def test_restart_failure_restores_previous(self):
        self.switch.side_effect = [RuntimeError('health check failed'), None]
        with self.assertRaises(RuntimeError):
            bot.rollout(self.new)
        self.assertEqual([c.args[0] for c in self.switch.call_args_list], [self.target, self.previous])

    def test_repeat_is_read_only(self):
        self.head.return_value = self.old
        self.assertEqual(bot.rollout(self.old), 'current')
        self.probe.assert_called_once_with(self.old)
        self.switch.assert_not_called()

    def test_install(self):
        self.assertEqual(bot.rollout(self.new), 'activated')
        self.switch.assert_called_once_with(self.target)
        self.assertTrue(self.previous.exists())

    def test_archive_scope(self):
        for path, kind in (('web/../../escape', tarfile.REGTYPE), ('web/link',tarfile.SYMTYPE),
                           ('revision.env',tarfile.REGTYPE), ('web/link',tarfile.LNKTYPE)):
            data = io.BytesIO()
            with tarfile.open(mode='w', fileobj=data) as archive:
                info = tarfile.TarInfo(path)
                info.type = kind
                archive.addfile(info)
            with self.assertRaisesRegex(ValueError, 'Unexpected repository file'):
                bot.unpack(data.getvalue(), self.target)


if __name__ == '__main__':
    unittest.main()
