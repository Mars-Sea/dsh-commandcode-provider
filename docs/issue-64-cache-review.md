# Issue #64: CLI Route Image-Boundary Prompt Cache Evidence

Live authenticated A/B probes established two boundaries:

1. **Messages route (`/provider/v1/messages`)**: honors Anthropic `cache_control` breakpoints (measured 99.7% cache read-back across multi-turn image sessions).
2. **CLI route (`/v1/generate` since command-code@1.95.0; `/alpha/generate` before that)**: even with byte-identical history and CLI-parity fields (`permissionMode: "standard"`, omitted `temperature`, no synthetic image note), the server retreats cache reads to the first image boundary; attaching `cache_control` to image parts does not resolve it.

Because older pixels cannot be re-inspected once offloaded, `offloadSeenImagesForCache` remains strictly **opt-in** (`false` by default).

## Collecting a Stream Trace

Set `DSH_COMMANDCODE_TRACE=/path/to/trace.jsonl` (bounded to 4 MiB, records hashes/metadata only by default; treat any raw trace file as sensitive because it may contain conversation text).
