import { describe, expect, it } from "vitest";
import { group, variants, youtube, youtubeId } from "./videos";
describe("videos on a page", () => {
  it("recognizes single YouTube videos only", () => {
    expect(youtubeId("https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=1")).toBe("aqz-KE-bpKQ");
    expect(youtubeId("https://www.youtube.com/shorts/aqz-KE-bpKQ")).toBe("aqz-KE-bpKQ");
    expect(youtubeId("https://www.youtube.com/")).toBeNull();
    expect(youtubeId("https://youtube.com.example.test/watch?v=aqz-KE-bpKQ")).toBeNull();
  });
  it("lists the player's qualities and ignores a player for another video", () => {
    const player = {
      id: "aqz-KE-bpKQ",
      title: "Bunny",
      formats: [
        { height: 720, size: 1048576, mime: 'video/webm; codecs="vp9"' },
        { height: 720, size: 2097152, mime: 'video/mp4; codecs="avc1"' },
        { height: 0, size: 1048576, mime: "audio/mp4" },
      ],
    };
    const found = youtube("aqz-KE-bpKQ", "(2) Bunny - YouTube", player);
    expect(found.choices.map((c) => [c.label, c.detail, c.height])).toEqual([
      ["720p", "3 MB", 720],
      ["Audio only", "1 MB", 0],
    ]);
    const other = youtube("aaaaaaaaaaa", "(2) Other - YouTube", player);
    expect(other.title).toBe("Other");
    expect(other.choices).toHaveLength(5);
  });
  it("folds the playlists of one stream into its qualities", () => {
    const master = "https://cdn.test/a/master.m3u8";
    const text =
      "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=1280x720\nhigh.m3u8\n";
    const list = variants(text, master);
    expect(list).not.toBeNull();
    const found = group("Page", [], [master, "https://cdn.test/a/low.m3u8"], new Map([[master, list ?? []]]));
    expect(found).toHaveLength(1);
    expect(found[0]?.choices.map((c) => c.label)).toEqual(["Best quality", "720p", "360p"]);
    expect(variants("#EXTM3U\n#EXTINF:4,\na.ts", master)).toBeNull();
  });
});
