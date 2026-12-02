# Karthik Docs: one image serving the editor and the API from the same origin.
#   docker build -t karthik-docs .
# Configure it with environment variables (docs/DEPLOYMENT.md); it runs the
# "prod" profile, which refuses to start without DB_URL, DB_USERNAME,
# DB_PASSWORD and APP_JWT_SECRET.

# 1) The editor → /web/dist
FROM node:22-alpine AS web
WORKDIR /web
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html layout.html vite.config.js ./
COPY public ./public
COPY src ./src
RUN npm run build

# 2) The API → app.jar (tests run in CI, not in the image build)
FROM maven:3.9-eclipse-temurin-21 AS api
WORKDIR /api
COPY backend/pom.xml ./
RUN mvn -B -q dependency:go-offline
COPY backend/src ./src
RUN mvn -B -q -DskipTests package && cp target/karthik-docs-api-*.jar /api/app.jar

# 3) Runtime: a JRE, the jar, the built editor; not root.
FROM eclipse-temurin:21-jre-alpine
RUN addgroup -S app && adduser -S -G app app  && mkdir -p /data/generation && chown app:app /data/generation
WORKDIR /app
COPY --from=api /api/app.jar ./app.jar
COPY --from=web /web/dist ./public
ENV SPRING_PROFILES_ACTIVE=prod \
    APP_STATIC_DIR=file:/app/public/ \
    SERVER_PORT=8080 \
    JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=75 -XX:+ExitOnOutOfMemoryError"
USER app
EXPOSE 8080
# Ready = up and the database reachable (see management.endpoint.health.group.readiness).
HEALTHCHECK --interval=15s --timeout=3s --start-period=60s --retries=4 \
  CMD wget -qO- http://127.0.0.1:8080/actuator/health/readiness > /dev/null || exit 1
ENTRYPOINT ["java", "-jar", "/app/app.jar"]
