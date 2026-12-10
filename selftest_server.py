"""Privacy check for /api/shared: .venv/Scripts/python selftest_server.py"""
import asyncio
import json
from unittest import mock

from aiohttp.test_utils import make_mocked_request

import server

server.shared.update(rev=1, overrides={}, calls=[{"id": 1, "transcript": "secret"}],
                     bookings={"dental": [{"date": "2026-12-10", "slots": ["10:00"], "code": "GF-1", "service": "Filling", "name": "Asha", "phone": "98765"}]})


def req(method, ip, headers=None, body=None):
    transport = mock.Mock()
    transport.get_extra_info.side_effect = lambda k, d=None: (ip, 1234) if k == "peername" else d
    r = make_mocked_request(method, "/api/shared", headers=headers or {}, transport=transport)
    if body is not None:
        r.json = mock.AsyncMock(return_value=body)
    return r


async def main():
    owner = json.loads((await server.get_shared(req("GET", "127.0.0.1"))).text)
    assert owner["bookings"]["dental"][0]["name"] == "Asha" and owner["calls"]
    for ip, headers in (("192.168.1.20", {}), ("127.0.0.1", {"X-Forwarded-For": "1.2.3.4"})):
        phone = (await server.get_shared(req("GET", ip, headers))).text
        assert "Asha" not in phone and "98765" not in phone and "secret" not in phone, phone
        assert "GF-1" in phone  # slot still shows as taken
    r = await server.post_shared(req("POST", "192.168.1.20", body={"kind": "clear", "bizId": "dental"}))
    assert r.status == 403
    print("ok  phones see taken slots, no names, numbers or transcripts; cannot clear data")

    # Hosted (Render): the owner is whoever sends OWNER_KEY, through the proxy.
    server.OWNER_KEY = "uat-secret"
    via = {"X-Forwarded-For": "1.2.3.4"}
    hosted = json.loads((await server.get_shared(req("GET", "10.0.0.5", {**via, "X-Owner-Key": "uat-secret"}))).text)
    assert hosted["bookings"]["dental"][0]["name"] == "Asha"
    wrong = (await server.get_shared(req("GET", "10.0.0.5", {**via, "X-Owner-Key": "guess"}))).text
    assert "Asha" not in wrong
    server.OWNER_KEY = ""
    assert "Asha" not in (await server.get_shared(req("GET", "10.0.0.5", {**via, "X-Owner-Key": ""}))).text
    print("ok  owner key unlocks the dashboard from anywhere; a wrong or empty key does not")

    server.MAX_CALLS_PER_DAY = 2
    assert [server._daily_cap_hit("t") for _ in range(3)] == [False, False, True]
    print("ok  daily call cap stops the third call when the cap is 2")


with mock.patch.object(server, "_save_shared"):
    asyncio.run(main())
