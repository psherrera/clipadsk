"""Publicaciones de fotos de Facebook: enlaces /share/ y galería."""
from fastapi.testclient import TestClient

import main

client = TestClient(main.app)
SHARE = "https://www.facebook.com/share/19xCosQ581/"
POST = "https://www.facebook.com/100063674329070/posts/1853719666760493/"
PCB = "https://www.facebook.com/media/set/?set=pcb.1853719666760493"
FILES = [{"url": f"https://scontent.xx.fbcdn.net/{n}.jpg",
          "metadata": {"extension": "jpg", "username": "Escuela", "caption": "Celebración"}} for n in (1, 2)]


class FakeResponse:
    def __init__(self, url):
        self.url = url

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def test_share_link_is_expanded_without_tracking(monkeypatch):
    monkeypatch.setattr(main.requests, "get", lambda url, **kw: FakeResponse(POST + "?rdid=abc#x"))
    assert main.resolve_facebook_share(SHARE) == POST


def test_share_link_kept_if_facebook_asks_for_login(monkeypatch):
    monkeypatch.setattr(main.requests, "get",
                        lambda url, **kw: FakeResponse("https://www.facebook.com/login/?next=x"))
    assert main.resolve_facebook_share(SHARE) == SHARE


def test_gallery_urls():
    assert main.facebook_gallery_urls(POST) == [PCB, POST]
    slug = "https://www.facebook.com/1/posts/celebraci%C3%B3n-final/1853719666760493/"
    assert main.facebook_gallery_urls(slug)[0] == PCB
    photo = "https://www.facebook.com/photo/?fbid=1&set=pcb.2"
    assert main.facebook_gallery_urls(photo) == [photo]


def test_gallery_urls_story_php():
    story = "https://www.facebook.com/story.php?story_fbid=4780501528893504&id=100008011112042"
    assert main.facebook_gallery_urls(story) == [
        "https://www.facebook.com/media/set/?set=pcb.4780501528893504",
        "https://www.facebook.com/permalink.php?story_fbid=4780501528893504&id=100008011112042"]


def test_video_info_falls_back_to_photos(monkeypatch):
    main._CAROUSEL_CACHE.clear()

    async def same(url):
        return POST

    def fail(url):
        raise RuntimeError("Cannot parse data")

    monkeypatch.setattr(main, "resolve_url", same)
    monkeypatch.setattr(main, "ytdlp_extract", fail)
    monkeypatch.setattr(main, "get_instagram_carousel_info", lambda url, cookies: FILES if url == PCB else [])
    r = client.post("/api/video-info", json={"url": SHARE})
    assert r.status_code == 200
    body = r.json()
    assert len(body["carousel"]) == 2
    assert body["uploader"] == "Escuela" and body["title"] == "Celebración"
    assert body["can_transcribe"] is False
