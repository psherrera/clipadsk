"""3.4.2: no perder correcciones ni archivos, actualizar sin pisar cambios, y arreglos de Instagram."""
import io
import sqlite3
import subprocess as sp
import zipfile

import pytest
from fastapi.testclient import TestClient

import history as hist
import main

client = TestClient(main.app)
SHARE = "https://www.instagram.com/share/DtJ75zAIT"


@pytest.fixture
def db(tmp_path, monkeypatch):
    path = str(tmp_path / "h.db")
    hist.init(path)
    monkeypatch.setattr(main, "DB_FILE", path)
    return path


# ─── Historial ──────────────────────────────────────────────────────────────

def test_retranscribing_keeps_manual_corrections(db):
    entry = {"url": "https://youtu.be/a", "title": "t", "transcript": "de la máquina"}
    first = hist.upsert(db, entry)
    assert hist.upsert(db, entry) == first            # sin corregir: se actualiza la misma
    hist.update(db, first, transcript="corregido")
    assert hist.has_edited(db, entry)
    second = hist.upsert(db, entry)
    assert second != first and hist.get(db, first)["transcript"] == "corregido"
    assert hist.upsert(db, entry) == second           # no se acumulan copias
    hist.update(db, second, transcript="corregida también")
    assert hist.upsert(db, entry) not in (first, second)


def test_renaming_is_not_a_correction(db):
    entry = {"url": "u", "title": "t", "transcript": "x"}
    item = hist.upsert(db, entry)
    hist.update(db, item, title="otro")
    assert hist.upsert(db, entry) == item


def test_same_name_different_files(db):
    def save(text, key):
        return client.post("/api/history", json={"url": "whatsapp:audio.ogg", "transcript": text, "file_key": key}).json()["id"]
    one, two = save("entrevista uno", "aaa"), save("entrevista dos", "bbb")
    assert one != two and hist.get(db, one)["transcript"] == "entrevista uno"
    assert hist.get(db, one)["url"] == "whatsapp:audio.ogg"
    assert save("entrevista uno", "aaa") == one


def test_fingerprint_depends_on_content(tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    a.write_bytes(b"1"); b.write_bytes(b"2")
    assert main.file_fingerprint(str(a)) != main.file_fingerprint(str(b))


def test_old_database_is_migrated(tmp_path):
    path = str(tmp_path / "vieja.db")
    with sqlite3.connect(path) as conn:
        conn.executescript(hist._SCHEMA.replace(",\n    edited INTEGER NOT NULL DEFAULT 0", ""))
        for key, updated in (("igual", "2026-01-01"), ("tocada", "2026-01-02")):
            conn.execute("INSERT INTO history (key, url, transcript, created_at, updated_at) VALUES (?, ?, 'x', '2026-01-01', ?)",
                         (key, key, updated))
    hist.init(path)
    hist.init(path)  # la segunda vez no cambia nada
    assert not hist.has_edited(path, {"url": "igual"}) and hist.has_edited(path, {"url": "tocada"})
    assert hist.list_items(path)["total"] == 2


def test_job_warns_when_a_corrected_version_was_kept(db, monkeypatch):
    import asyncio
    url = "https://youtu.be/a"
    item = hist.upsert(db, {"url": url, "transcript": "x"})
    hist.update(db, item, transcript="corregido")

    async def fake(*args):
        return {"transcript": "nuevo", "segments": []}
    monkeypatch.setattr(main, "transcribe_url", fake)
    job = {"id": "j1", "url": url, "lang": "es", "title": "t", "status": "queued"}
    asyncio.run(main._run_job(job))
    assert job["status"] == "done" and job["history_id"] != item
    assert main.KEPT_EDITED_MSG in job["result"]["warnings"]


# ─── Actualizar la app ──────────────────────────────────────────────────────

def git(cwd, *args):
    return sp.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout


@pytest.fixture
def repos(tmp_path):
    remote, local = tmp_path / "remote", tmp_path / "local"
    remote.mkdir()
    git(remote, "init", "-q", "-b", "main")
    (remote / "a.txt").write_text("1\n2\n3\n4\n5\n6\n7\n8\n")
    git(remote, "add", "."); git(remote, "commit", "-qm", "v1")
    git(tmp_path, "clone", "-q", str(remote), str(local))
    return remote, local


def publish(remote, text):
    (remote / "a.txt").write_text(text)
    git(remote, "commit", "-qam", "v2")


def test_update_offline_does_not_touch_local_changes(repos, monkeypatch):
    remote, local = repos
    (local / "a.txt").write_text("mi cambio")
    git(local, "remote", "set-url", "origin", str(remote) + "-no-existe")
    monkeypatch.setenv("GIT_REPO_DIR", str(local))
    monkeypatch.setattr(main, "_update_from_zip", lambda root: pytest.fail("no debe usar el ZIP"))
    assert "error" in main._update_app()
    assert (local / "a.txt").read_text() == "mi cambio" and git(local, "stash", "list") == ""


def test_update_puts_local_changes_back(repos):
    remote, local = repos
    publish(remote, "1 nuevo\n2\n3\n4\n5\n6\n7\n8\n")
    (local / "a.txt").write_text("1\n2\n3\n4\n5\n6\n7\n8 mío\n")
    changed, _, error, notice = main._update_with_git(str(local))
    assert changed and error is None and notice is None
    assert (local / "a.txt").read_text() == "1 nuevo\n2\n3\n4\n5\n6\n7\n8 mío\n"
    assert git(local, "stash", "list") == ""


def test_update_conflict_leaves_app_clean_and_keeps_changes(repos):
    remote, local = repos
    publish(remote, "de GitHub")
    (local / "a.txt").write_text("mío")
    changed, _, error, notice = main._update_with_git(str(local))
    assert changed and error is None and "git stash" in notice
    assert (local / "a.txt").read_text() == "de GitHub"   # sin marcas de conflicto
    assert "mío" in git(local, "stash", "show", "-p")


def test_update_with_unpushed_commits_keeps_everything(repos, monkeypatch):
    remote, local = repos
    publish(remote, "de GitHub")
    (local / "b.txt").write_text("b"); git(local, "add", "."); git(local, "commit", "-qm", "mío")
    (local / "a.txt").write_text("sin commitear")
    monkeypatch.setenv("GIT_REPO_DIR", str(local))
    monkeypatch.setattr(main, "_update_from_zip", lambda root: pytest.fail("no debe usar el ZIP"))
    assert "error" in main._update_app()
    assert (local / "a.txt").read_text() == "sin commitear" and (local / "b.txt").exists()


def test_update_does_not_pop_an_older_stash(repos):
    """Un stash previo de Pablo no se aplica solo si esta vez no había nada para apartar."""
    remote, local = repos
    (local / "a.txt").write_text("guardado antes"); git(local, "stash", "push", "-q")
    publish(remote, "de GitHub")
    (local / "b.txt").write_text("b"); git(local, "add", "."); git(local, "commit", "-qm", "mío")
    assert main._update_with_git(str(local))[2]
    assert len(git(local, "stash", "list").splitlines()) == 1


# ─── Instagram ──────────────────────────────────────────────────────────────

class FakeResponse:
    def __init__(self, url):
        self.url = url

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


@pytest.mark.parametrize("final, expected", [
    ("https://www.instagram.com/reel/ABC_1-x/?igsh=zzz", "https://www.instagram.com/reel/ABC_1-x/"),
    ("https://www.instagram.com/diario/p/ABC/", "https://www.instagram.com/p/ABC/"),
    ("https://www.instagram.com/accounts/login/?next=%2Fp%2FABC%2F", "https://www.instagram.com/p/ABC/"),
    ("https://www.instagram.com/accounts/login/?next=https%3A%2F%2Fevil.test%2Fp%2FABC%2F", SHARE),
    ("https://www.instagram.com/share/p/XYZ/", SHARE),
    ("https://www.instagram.com/", SHARE),
])
def test_instagram_share_is_expanded(monkeypatch, final, expected):
    monkeypatch.setattr(main, "find_cookie_file", lambda url: None)
    monkeypatch.setattr(main.requests, "get", lambda url, **kw: FakeResponse(final))
    assert main.is_instagram_share(SHARE)
    assert main.resolve_instagram_share(SHARE) == expected


def test_gallery_dl_is_asked_for_direct_videos(monkeypatch):
    seen = {}

    def run(cmd, **kw):
        seen["cmd"] = cmd
        return sp.CompletedProcess(cmd, 0, "[]", "")
    monkeypatch.setattr(main.shutil, "which", lambda name: "gallery-dl")
    monkeypatch.setattr(main.subprocess, "run", run)
    main.get_instagram_carousel_info("https://www.instagram.com/p/X/")
    assert "extractor.instagram.videos=merged" in seen["cmd"]


def test_ytdl_url_is_replaced_by_the_direct_one():
    data = main.carousel_from_gallery([{"url": "ytdl:https://www.instagram.com/p/X/1.mp4",
                                        "metadata": {"extension": "mp4", "video_url": "https://cdn.test/v.mp4"}}])
    assert data["items"][0]["url"] == "https://cdn.test/v.mp4"


def test_incomplete_zip_says_what_is_missing(monkeypatch, tmp_path):
    items = [{"url": f"https://cdn.test/{n}", "thumb": None, "is_video": n == 1, "ext": "jpg"} for n in range(3)]

    async def same(url):
        return url

    def fetch(item):
        if item["is_video"]:
            raise RuntimeError("no")
        return b"x"
    monkeypatch.setattr(main, "resolve_url", same)
    monkeypatch.setattr(main, "get_carousel", lambda url: {"items": items, "username": "u"})
    monkeypatch.setattr(main, "_fetch_carousel_item", fetch)
    monkeypatch.setattr(main, "DOWNLOAD_FOLDER", str(tmp_path))
    r = client.post("/api/download", json={"url": "https://www.instagram.com/p/X/", "format_id": "carousel_images"})
    assert r.status_code == 200 and r.headers["x-clipa-faltaron"] == "2"
    assert len(zipfile.ZipFile(io.BytesIO(r.content)).namelist()) == 2
