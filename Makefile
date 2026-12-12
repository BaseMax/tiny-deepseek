COMPOSE := docker compose

.PHONY: setup up down logs health passwd

setup:
	@test -f .env || cp .env.example .env
	$(COMPOSE) --profile setup run --rm --build setup

up:
	@test -f .env || { echo "No .env yet. Run make setup first."; exit 1; }
	@grep -Eq "^WEB_HASH='[^']+'" .env || { echo "WEB_HASH is empty in .env. Run make passwd and paste the hash between the single quotes."; exit 1; }
	$(COMPOSE) up -d --build

down:
	$(COMPOSE) down

logs:
	$(COMPOSE) logs -f --tail=100 engine web

health:
	@$(COMPOSE) ps
	@$(COMPOSE) exec -T engine bash -c 'curl -fsS "http://127.0.0.1:$$SERVER_PORT/health" && echo'

passwd:
	docker run --rm -it caddy:2-alpine caddy hash-password
