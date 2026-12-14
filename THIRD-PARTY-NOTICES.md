# Third-party notices

This file lists third-party code that is used under a licence with conditions beyond the MIT licence of this project. Other dependencies are installed by `npm ci` and `cargo` with their own licence files; their licences are in the packages themselves.

## @breezystack/lamejs (LGPL-3.0)

- Package: `@breezystack/lamejs` 1.2.7, a JavaScript port of the LAME MP3 encoder.
- Used by: `packages/core/src/audio/lame-encoder.ts` (the only file that imports it), which encodes recordings to MP3.
- How: as an unmodified npm dependency, declared in `apps/capture/package.json` and installed from the npm registry by `npm ci`. It is not copied into this repository and has not been changed; the built app bundles it (minified).
- Source: https://github.com/shijinyu/lamejs (the package's repository), and the installed package itself (`node_modules/@breezystack/lamejs`, from https://www.npmjs.com/package/@breezystack/lamejs).
- Licence: the GNU Lesser General Public License, version 3. The text is in `licenses/LGPL-3.0.txt`, which also holds the text of the GNU General Public License, version 3 that it incorporates.
- Replacing it: because the library is a separate package and not part of this project's source, you can replace it with a modified version of your own: change the version in `apps/capture/package.json` (or alias the package), run `npm install`, then rebuild with the steps in `README.md`.
