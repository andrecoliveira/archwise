# Licenses of the vendored precision-review fixtures

The files in this directory are trimmed copies of open-source projects, used only as test input for the Phase 4 precision review ([docs/precision-review.md](../../../../docs/precision-review.md)). They are never executed. Each copy keeps only the files the analyzers read, unmodified. `scripts/vendor-precision-fixtures.mjs` regenerates them from the pinned commits.

| Fixture     | Project                                                                                             | Commit                                     | License    |
| ----------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------ | ---------- |
| `voting.ts` | [dockersamples/example-voting-app](https://github.com/dockersamples/example-voting-app)             | `63e9150ca17af4ed05880d4245e486481f73fcb4` | Apache-2.0 |
| `msdemo.ts` | [GoogleCloudPlatform/microservices-demo](https://github.com/GoogleCloudPlatform/microservices-demo) | `c7cb6d5bfd6ea3aed768634ebbcb98cb7a523712` | Apache-2.0 |
| `turbo.ts`  | [vercel/turborepo](https://github.com/vercel/turborepo), `examples/with-docker`                     | `fce8bbdb65868e683f9e2970039cd7500fd86e63` | MIT        |

Copyright of the copied files remains with their authors: Docker, Inc. and contributors; Google LLC; Vercel, Inc. The Apache License 2.0 text is the repository's [LICENSE](../../../../LICENSE). The MIT license of Turborepo follows.

## MIT License (vercel/turborepo)

Copyright (c) 2026 Vercel, Inc

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
