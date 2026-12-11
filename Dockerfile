FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine
# git-daemon fournit `git http-backend` (clone / push en HTTP)
RUN apk add --no-cache git git-daemon
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY --from=build /app/dist ./dist
ENV WELD_DATA=/data PORT=4680
VOLUME /data
EXPOSE 4680
CMD ["node", "server/main.ts"]
