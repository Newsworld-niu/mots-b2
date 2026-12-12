/** Compare the bytes that would be written. Propagate actual read errors. */
export function artifactDiff(artifacts: { path: string; content: string }[], read: (path: string) => Buffer) {
  return artifacts
    .filter(({ path, content }) => {
      try {
        return !read(path).equals(Buffer.from(content));
      } catch (err) {
        if (err instanceof Error && "code" in err && err.code === "ENOENT") return true;
        throw err;
      }
    })
    .map((a) => a.path);
}
