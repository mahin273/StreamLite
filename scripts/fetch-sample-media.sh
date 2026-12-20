#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MEDIA_DIR="$ROOT_DIR/sample-media"
SYNTHETIC_ONLY=false
FORCE=false

for arg in "$@"; do
  case "$arg" in
    --synthetic) SYNTHETIC_ONLY=true ;;
    --force) FORCE=true ;;
    -h|--help)
      echo "Usage: $0 [--synthetic] [--force]"
      echo "Fetches Creative Commons sample clips or synthesizes H.264/AAC fixtures with bundled ffmpeg-static."
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

mkdir -p "$MEDIA_DIR"

FFMPEG_BIN="$(node -e "const p = require('ffmpeg-static'); if (!p) process.exit(1); console.log(p);" 2>/dev/null || command -v ffmpeg || true)"
FFPROBE_BIN="$(node -e "const p = require('ffprobe-static'); if (!p || !p.path) process.exit(1); console.log(p.path);" 2>/dev/null || command -v ffprobe || true)"

if [[ -z "$FFMPEG_BIN" ]]; then
  echo "[fetch-sample-media] Error: ffmpeg binary not found (run npm install first or install ffmpeg)" >&2
  exit 1
fi

download_or_synthesize_clip() {
  local name="$1"
  local url="$2"
  local color="$3"
  local freq="$4"
  local out_mp4="$MEDIA_DIR/${name}.mp4"
  local out_poster="$MEDIA_DIR/${name}.jpg"

  if [[ "$FORCE" == "false" && -s "$out_mp4" && -s "$out_poster" ]]; then
    echo "[fetch-sample-media] Reusing cached $out_mp4"
    return 0
  fi

  local downloaded=false
  if [[ "$SYNTHETIC_ONLY" == "false" && -n "$url" ]] && command -v curl >/dev/null 2>&1; then
    echo "[fetch-sample-media] Downloading Creative Commons clip: $name ..."
    if curl -fsSL --connect-timeout 6 --max-time 45 "$url" -o "${out_mp4}.tmp" && [[ -s "${out_mp4}.tmp" ]]; then
      mv "${out_mp4}.tmp" "$out_mp4"
      downloaded=true
    else
      rm -f "${out_mp4}.tmp"
      echo "[fetch-sample-media] Mirror unreachable for $name; synthesizing CC-safe H.264/AAC test clip..."
    fi
  fi

  if [[ "$downloaded" == "false" ]]; then
    echo "[fetch-sample-media] Generating synthetic MP4 clip: $name ..."
    "$FFMPEG_BIN" -y -loglevel error \
      -f lavfi -i "testsrc2=size=1280x720:rate=24:duration=6,eq=brightness=0.02:saturation=1.2,drawbox=x=0:y=0:w=1280:h=64:color=${color}@0.7:t=fill" \
      -f lavfi -i "sine=frequency=${freq}:duration=6" \
      -c:v libx264 -preset ultrafast -pix_fmt yuv420p -g 24 -keyint_min 24 \
      -c:a aac -b:a 96k -movflags +faststart \
      "$out_mp4"
  fi

  # Extract JPEG poster frame from the clip
  "$FFMPEG_BIN" -y -loglevel error -ss 00:00:01 -i "$out_mp4" -frames:v 1 -q:v 3 "$out_poster"

  if [[ -n "$FFPROBE_BIN" ]]; then
    local streams
    streams="$("$FFPROBE_BIN" -v error -show_entries stream=codec_type,width,height -of csv=p=0 "$out_mp4" | tr '\n' ' ')"
    echo "[fetch-sample-media] Verified $out_mp4 -> [$streams]"
  fi
}

# Public Creative Commons Blender Foundation Open Movie trailers / test mirrors
download_or_synthesize_clip "big-buck-bunny" "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4" "0x1d4ed8" "440"
download_or_synthesize_clip "sintel" "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4" "0x9333ea" "523"
download_or_synthesize_clip "tears-of-steel" "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4" "0xbe123c" "659"

cat > "$MEDIA_DIR/subtitles-en.vtt" <<'EOF'
WEBVTT

00:00:00.200 --> 00:00:03.000
StreamLite Open Movie Sample Stream

00:00:03.000 --> 00:00:05.800
Adaptive Bitrate HLS Verification Track
EOF

echo "[fetch-sample-media] Sample media ready in $MEDIA_DIR"
