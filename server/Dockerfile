FROM node:22-alpine

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY src ./src

ENV NODE_ENV=production
ENV NODE_OPTIONS="--max-old-space-size=48 --max-semi-space-size=1"
ENV ADEPRINT_SERVER_PORT=8080
ENV ADEPRINT_SERVER_HOST=0.0.0.0

EXPOSE 8080

CMD ["node", "src/index.js"]
