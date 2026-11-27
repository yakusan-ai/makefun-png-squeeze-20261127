# PNG Squeeze

A deterministic, lossless PNG re-encoder for Node 22, using only standard libraries.
It preserves all RGBA samples, including colours of fully transparent pixels.
It explores palette and channel reduction, fixed and adaptive row filters, and
bounded zlib compression trials. No dependencies or installation are required.

Run `MAKEFUN_INPUT_DIR=/path/to/input MAKEFUN_OUTPUT_DIR=/path/to/output node main.ts`.
The defaults are `/input` and `/output`. Each input subdirectory contains
`image.png`; the corresponding output subdirectory receives its re-encoded PNG.
Supported inputs are non-interlaced, 8-bit grey, RGB, palette, grey-alpha and RGBA
PNGs. Output uses only IHDR, optional PLTE/tRNS, IDAT and IEND chunks.
