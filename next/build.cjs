const esbuild = require("esbuild");

esbuild.buildSync({
  entryPoints: ["next/workspace.tsx"],
  bundle: true,
  minify: true,
  target: "chrome126",
  outfile: "next/out/workspace.js",
  define: { "process.env.NODE_ENV": '"production"' }
});
