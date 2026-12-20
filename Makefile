COMPOSE_FILE := deploy/docker-compose.yml

.PHONY: up down down-v up-obs down-obs up-app down-app restart ps logs migrate build lint typecheck test e2e fetch-media seed load openapi openapi-lint clean

up:
	docker compose --env-file .env -f $(COMPOSE_FILE) --profile core up -d --wait

down:
	docker compose --env-file .env -f $(COMPOSE_FILE) --profile core down

down-v:
	docker compose --env-file .env -f $(COMPOSE_FILE) --profile core --profile obs down -v

up-obs:
	docker compose --env-file .env -f $(COMPOSE_FILE) --profile core --profile obs up -d --wait

down-obs:
	docker compose --env-file .env -f $(COMPOSE_FILE) --profile obs down

up-app:
	docker compose --env-file .env -f $(COMPOSE_FILE) --profile core --profile app up -d --build --wait

down-app:
	docker compose --env-file .env -f $(COMPOSE_FILE) --profile app down

restart: down up

ps:
	docker compose --env-file .env -f $(COMPOSE_FILE) --profile core --profile obs ps

logs:
	docker compose --env-file .env -f $(COMPOSE_FILE) --profile core logs -f

migrate:
	DATABASE_URL="$${AUTH_DB_URL:-postgres://auth:10273@localhost:5438/auth_db}" npm run migrate:up --workspace=@streamlite/auth-service
	DATABASE_URL="$${CATALOG_DB_URL:-postgres://catalog:10273@localhost:5433/catalog_db}" npm run migrate:up --workspace=@streamlite/catalog-service
	DATABASE_URL="$${UPLOAD_DB_URL:-postgres://upload:10273@localhost:5434/upload_db}" npm run migrate:up --workspace=@streamlite/upload-service
	DATABASE_URL="$${TRANSCODER_DB_URL:-postgres://transcoder:10273@localhost:5439/transcoder_db}" npm run migrate:up --workspace=@streamlite/transcoder-service
	DATABASE_URL="$${WATCH_DB_URL:-postgres://watch:10273@localhost:5436/watch_db}" npm run migrate:up --workspace=@streamlite/watch-history-service
	DATABASE_URL="$${RECO_DB_URL:-postgres://reco:10273@localhost:5437/reco_db}" npm run migrate:up --workspace=@streamlite/recommendation-service

build:
	npm run build

lint:
	npm run lint

typecheck:
	npm run typecheck

test:
	npm test

e2e:
	./scripts/e2e.sh

fetch-media:
	./scripts/fetch-sample-media.sh

seed:
	./scripts/seed.sh

load:
	./scripts/run-loadtest.sh

openapi:
	npm run openapi:generate

openapi-lint:
	npm run openapi:lint

clean:
	npm run clean
