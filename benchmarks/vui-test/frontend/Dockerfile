FROM node:22-alpine AS build

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html tsconfig.json vite.config.ts ./
COPY src ./src
ARG VITE_WORKSPACE_TIMEZONE=true
RUN VITE_WORKSPACE_TIMEZONE=$VITE_WORKSPACE_TIMEZONE npm run build

FROM nginx:1.29-alpine

ENV NGINX_ENTRYPOINT_QUIET_LOGS=1

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
