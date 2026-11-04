#!/usr/bin/env bash
# Kullanım: sudo bash deploy/setup.sh goccord.alanadin.com ses.alanadin.com
# Ubuntu sunucuda Docker'ı kurar, gizli anahtarları üretir ve Goccord'u başlatır.
# Tekrar çalıştırmak güvenlidir: var olan .env dosyasındaki anahtarlar korunur.
set -euo pipefail

APP_DOMAIN="${1:-}"
LIVEKIT_DOMAIN="${2:-}"
if [[ -z "$APP_DOMAIN" || -z "$LIVEKIT_DOMAIN" ]]; then
  echo "Kullanım: sudo bash deploy/setup.sh goccord.alanadin.com ses.alanadin.com" >&2
  exit 1
fi
if [[ "$(id -u)" -ne 0 ]]; then
  echo "Bu betiği sudo ile çalıştır." >&2
  exit 1
fi

cd "$(dirname "$0")"

if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi

# Oracle'ın Ubuntu imajı, panelde açılsa bile bu portları sunucu içinde engeller.
open_port() {
  local proto="$1" port="$2"
  iptables -C INPUT -p "$proto" --dport "$port" -j ACCEPT 2>/dev/null \
    || iptables -I INPUT 1 -p "$proto" --dport "$port" -j ACCEPT
}
open_port tcp 80
open_port tcp 443
open_port udp 443
open_port tcp 7881
open_port udp 7882
if command -v netfilter-persistent >/dev/null 2>&1; then
  netfilter-persistent save
fi

if [[ ! -f .env ]]; then
  umask 077
  cat > .env <<EOF
APP_DOMAIN=$APP_DOMAIN
LIVEKIT_DOMAIN=$LIVEKIT_DOMAIN
LIVEKIT_API_KEY=API$(openssl rand -hex 8)
LIVEKIT_API_SECRET=$(openssl rand -hex 32)
SESSION_SECRET=$(openssl rand -hex 32)
YOUTUBE_API_KEY=
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
EOF
else
  sed -i "s|^APP_DOMAIN=.*|APP_DOMAIN=$APP_DOMAIN|; s|^LIVEKIT_DOMAIN=.*|LIVEKIT_DOMAIN=$LIVEKIT_DOMAIN|" .env
fi

docker compose up -d --build

echo
echo "Hazır: https://$APP_DOMAIN"
echo "Durum için: cd $(pwd) && sudo docker compose ps"
