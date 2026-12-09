// YouTube IFrame Player API の薄いラッパー
let ready;
function loadApi() {
  if (ready) return ready;
  ready = new Promise((res) => {
    window.onYouTubeIframeAPIReady = res;
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(s);
  });
  return ready;
}

export async function createPlayer(elId) {
  await loadApi();
  let onErr = () => {};
  let wantPlay = false;
  const p = await new Promise((res) => {
    const pl = new YT.Player(elId, {
      width: "100%", height: "100%",
      playerVars: { controls: 0, disablekb: 1, playsinline: 1, rel: 0, modestbranding: 1, iv_load_policy: 3 },
      events: {
        onReady: () => res(pl),
        onError: (e) => onErr(e.data),
        onStateChange: (e) => {
          // 広告明けや読み込み後に勝手に止まっていたら再開
          if (wantPlay && e.data === YT.PlayerState.CUED) pl.playVideo();
        },
      },
    });
  });
  let current = null;
  let prepIv = 0;
  const cancelPrep = () => { clearInterval(prepIv); prepIv = 0; };
  return {
    // 問題の前の準備：音を消して読み込み、広告があれば済ませて、本編が流れはじめたら start に戻して止める。
    // こうしておくと、本番の play() では広告なしですぐ鳴る。準備できたら（または20秒で）resolve。
    prepare(id, start) {
      cancelPrep();
      wantPlay = true;
      current = id;
      p.mute();
      p.loadVideoById({ videoId: id, startSeconds: start });
      return new Promise((res) => {
        const t0 = Date.now();
        let last = null, moves = 0;
        prepIv = setInterval(() => {
          const playing = p.getPlayerState() === YT.PlayerState.PLAYING;
          const t = p.getCurrentTime() || 0;
          // 本編の位置が start 付近から実際に進んでいれば「本編が流れている」
          if (playing && last != null && t > last && t >= start - 0.5) moves++;
          else if (!playing) moves = 0;
          last = t;
          const ok = moves >= 2;
          if (ok || Date.now() - t0 > 20000) {
            cancelPrep();
            wantPlay = false;
            p.pauseVideo();
            p.seekTo(start, true);
            res(ok);
          }
        }, 50);
      });
    },
    // id の start 秒から再生
    play(id, start) {
      cancelPrep();
      wantPlay = true;
      if (current !== id) {
        current = id;
        p.loadVideoById({ videoId: id, startSeconds: start });
      } else {
        p.seekTo(start, true);
        p.playVideo();
      }
      p.unMute();
    },
    // 次に再生する曲を先読み（再生はしない）
    cue(id, start) {
      if (current === id) return;
      current = id;
      wantPlay = false;
      p.cueVideoById({ videoId: id, startSeconds: start });
    },
    pause() { wantPlay = false; p.pauseVideo(); },
    stop() { cancelPrep(); wantPlay = false; p.stopVideo(); current = null; },
    time: () => p.getCurrentTime() || 0,
    playing: () => p.getPlayerState() === YT.PlayerState.PLAYING,
    // スマホで最初の1回はタップ操作の中で鳴らしておかないと、あとから自動で鳴らせない
    unlock() {
      p.mute();
      p.loadVideoById({ videoId: "GJI4Gv7NbmE", startSeconds: 0 });
      current = "GJI4Gv7NbmE";
      setTimeout(() => { p.pauseVideo(); p.unMute(); }, 600);
    },
    resume() { wantPlay = true; p.unMute(); p.playVideo(); },
    onError(cb) { onErr = cb; },
  };
}
