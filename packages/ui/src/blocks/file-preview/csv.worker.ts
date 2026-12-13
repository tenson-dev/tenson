import Papa from "papaparse";

self.onmessage = async ({ data }: MessageEvent<Blob>) => {
  try {
    // CSV has no mandatory header. Keep every row and preserve identifiers such as 001.
    const result = Papa.parse<string[]>(await data.text());
    self.postMessage(result.errors.some((error) => error.type === "Quotes") ? null : result.data);
  } catch {
    self.postMessage(null);
  }
};
