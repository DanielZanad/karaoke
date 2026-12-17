FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Relative by default: requests go through this container's /api proxy.
ARG VITE_API_URL=/api
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build

FROM nginx:1.29-alpine
RUN apk add --no-cache openssl
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --chmod=0755 tls-cert.sh /docker-entrypoint.d/40-tls-cert.sh
# Run by the `lan-ips` compose service (host networking) from this image.
COPY --chmod=0755 lan-ips.sh /usr/local/bin/lan-ips.sh
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80 443
