from app.build_info import read_build_info


def test_read_build_info_from_repo():
    info = read_build_info()
    assert info.version
    assert info.commit and len(info.commit) >= 7
    assert info.commit_date


def test_read_build_info_without_git(tmp_path):
    info = read_build_info(tmp_path)
    assert info.commit is None
    assert info.dirty is False
