"""A minimal Simple Suite link client (docs/SIMPLE_SUITE_LINK.md), speaking as Simple Viz does, for e2e tests."""
import json, os, socket, struct


class Link:
    def __init__(self, folder, timeout=30):
        with open(os.path.join(folder, "simple-budget.json")) as f:
            self.info = json.load(f)
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(timeout)
        self.sock.connect(self.info["endpoint"])
        self.last = 0
        self.events = []

    def send(self, op, **args):
        self.last += 1
        body = json.dumps({"id": self.last, "op": op, **args}).encode()
        self.sock.sendall(struct.pack(">I", len(body)) + body)

    def send_raw(self, data):
        self.sock.sendall(data)

    def _exact(self, n):
        b = b""
        while len(b) < n:
            c = self.sock.recv(n - len(b))
            if not c:
                raise ConnectionError("Simple Budget closed the connection")
            b += c
        return b

    def recv(self):
        """The next reply (events that arrive first are kept for wait_event)."""
        while True:
            m = json.loads(self._exact(struct.unpack(">I", self._exact(4))[0]))
            if "event" not in m:
                assert m["id"] == self.last, m
                return m
            self.events.append(m)

    def request(self, op, **args):
        self.send(op, **args)
        return self.recv()

    def wait_event(self, kind):
        for i, e in enumerate(self.events):
            if e["event"] == kind:
                return self.events.pop(i)
        while True:
            m = json.loads(self._exact(struct.unpack(">I", self._exact(4))[0]))
            if m.get("event") == kind:
                return m
            self.events.append(m)

    def closed(self):
        """True once Simple Budget has closed the connection."""
        try:
            return self.sock.recv(1) == b""
        except (ConnectionError, socket.timeout):
            return True

    def close(self):
        self.sock.close()


def hello(link, client="Simple Viz", token=None, scopes=("read",), profile_id=None):
    args = {"client": client, "version": "0.4.0", "protocol": 1, "scopes": list(scopes)}
    if token:
        args["token"] = token
    if profile_id:
        args["profileId"] = profile_id
    link.send("hello", **args)
