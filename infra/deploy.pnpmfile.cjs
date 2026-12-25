/**
 * Used only by `pnpm deploy` in the api and sync Dockerfiles.
 *
 * `@prisma/client` names the Prisma CLI and TypeScript as optional peers and never
 * loads them at runtime. packages/db has both as dev dependencies, so pnpm links them
 * to the client, and `deploy --prod` copied about 200 MB of them into each image.
 *
 * Not a root .pnpmfile.cjs: that one is part of the lockfile's checksum, and
 * Dependabot does not read it, so its pull requests would fail the frozen install.
 */
function readPackage(pkg) {
  if (pkg.name === '@prisma/client') {
    delete pkg.peerDependencies;
    delete pkg.peerDependenciesMeta;
  }
  return pkg;
}

module.exports = { hooks: { readPackage } };
