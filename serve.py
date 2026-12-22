"""Local dev server for Encore: serves ./app on http://127.0.0.1:5179 with caching off,
so the browser always loads your latest edits.  Run:  python serve.py"""
import functools
import http.server
import os

PORT = 5179
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "app")


class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    handler = functools.partial(NoCache, directory=ROOT)
    with http.server.ThreadingHTTPServer(("127.0.0.1", PORT), handler) as httpd:
        print(f"Encore running at http://127.0.0.1:{PORT}")
        httpd.serve_forever()
