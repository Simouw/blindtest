# Third-party notices

## Exportify

Blindtest's Spotify metadata importer was informed by the architecture of
[Exportify](https://github.com/watsonbox/exportify). The server-side PKCE
code-verifier/challenge helpers, bounded pagination, `Retry-After` handling,
token-safe error reporting and playlist-item normalization adapt Exportify's
MIT-licensed implementation. The browser side is Blindtest's own; no Exportify
client bundle is executed, and Spotify audio is never used.

Exportify is distributed under the MIT License:

```
The MIT License (MIT)

Copyright (c) 2015 Howard Wilson

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Audio previews

Blindtest streams 30-second preview clips and artwork served by Apple's public
iTunes Search API. No audio files are stored in this repository. Preview
availability is controlled by Apple and can change by track, storefront and time.
