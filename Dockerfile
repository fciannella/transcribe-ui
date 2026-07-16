FROM node:22-alpine

WORKDIR /app

RUN apk add --no-cache ffmpeg python3 py3-pip \
    && python3 -m pip install --break-system-packages --no-cache-dir yt-dlp \
    && mkdir -p /youtube-cookies

COPY package.json ./
RUN npm install --omit=dev

COPY server.js ./server.js
COPY public ./public

ENV NODE_ENV=production \
    PORT=3000

EXPOSE 3000 3443

CMD ["node", "server.js"]
