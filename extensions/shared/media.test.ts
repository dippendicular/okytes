import { describe, it, expect } from "vitest";
import { mediaSource, videoName } from "./capture";
describe("explicit media handoff",()=>{
  it("routes reviewed manifests without replacing their HTTP session origin",()=>{
    expect(mediaSource("https://example.test/video.m3u8?token=123")).toBe("hls+https://example.test/video.m3u8?token=123");
    expect(mediaSource("https://example.test/video.mpd")).toBe("dash+https://example.test/video.mpd");
    expect(()=>mediaSource("https://user:password@example.test/video.m3u8")).toThrow();
    expect(()=>mediaSource("https://example.test/file.zip")).toThrow();
  });
  it("names a video file after its page and leaves streams to the app",()=>{
    expect(videoName("https://cdn.test/a1b2.webm?t=1","Cats: part 1/2")).toBe("Cats part 1 2.webm");
    expect(videoName("https://cdn.test/get?id=5","Clip")).toBe("Clip.mp4");
    expect(videoName("https://cdn.test/a.mp4"," ")).toBeNull();
    expect(videoName("https://cdn.test/master.m3u8","Clip")).toBeNull();
  });
});
