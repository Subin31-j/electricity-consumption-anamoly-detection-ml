"""Application configuration loaded from environment variables."""
import os
from functools import lru_cache
from typing import List
from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_DEV_JWT_SECRET = "change_me_in_production"
_DEV_ADMIN_EMAIL = "admin.subin@gmail.com"
_DEV_ADMIN_PASSWORD = "subadmin@31"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # Deployment mode. Set ENVIRONMENT=production on any hosted deployment.
    # Render's automatic RENDER=true variable is also treated as production.
    ENVIRONMENT: str = "development"

    # Database
    DATABASE_URL: str = "postgresql+psycopg2://ecad:ecad_password@postgres:5432/ecad"

    # JWT / auth
    JWT_SECRET: str = _DEV_JWT_SECRET
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 1440

    # Admin bootstrap (development). Seeded as a hashed ADMIN user; never sent to frontend.
    ADMIN_EMAIL: str = _DEV_ADMIN_EMAIL
    ADMIN_PASSWORD: str = _DEV_ADMIN_PASSWORD
    ADMIN_NAME: str = "System Administrator"

    # CORS
    CORS_ORIGINS: str = "http://localhost:5173"

    # Consumer report "Electricity Usage Assessment" thresholds.
    # Basis: % of ALL analysed readings that at least two analysis methods
    # identified as unusual (cross-checked readings). Below SOME -> "Mostly
    # Normal"; SOME..FREQUENT -> "Some Unusual Patterns"; >= FREQUENT ->
    # "Frequent Unusual Patterns". Single-method analyses cannot be
    # cross-checked and are never rated higher than "Some Unusual Patterns".
    REPORT_ASSESSMENT_SOME_RATE: float = 2.0
    REPORT_ASSESSMENT_FREQUENT_RATE: float = 5.0

    @field_validator("DATABASE_URL")
    @classmethod
    def _normalise_database_url(cls, v: str) -> str:
        # Hosted providers (e.g. Render) supply postgres:// or postgresql://;
        # SQLAlchemy needs an explicit driver for psycopg2.
        for prefix in ("postgres://", "postgresql://"):
            if v.startswith(prefix):
                return "postgresql+psycopg2://" + v[len(prefix):]
        return v

    @property
    def is_production(self) -> bool:
        return self.ENVIRONMENT.strip().lower() == "production" or bool(os.getenv("RENDER"))

    @model_validator(mode="after")
    def _reject_dev_defaults_in_production(self) -> "Settings":
        if not self.is_production:
            return self
        problems = []
        if self.JWT_SECRET == _DEV_JWT_SECRET or len(self.JWT_SECRET) < 32:
            problems.append("JWT_SECRET must be a random value of at least 32 characters")
        if self.ADMIN_PASSWORD == _DEV_ADMIN_PASSWORD or len(self.ADMIN_PASSWORD) < 12:
            problems.append("ADMIN_PASSWORD must be a non-default value of at least 12 characters")
        if self.ADMIN_EMAIL == _DEV_ADMIN_EMAIL:
            problems.append("ADMIN_EMAIL must be set explicitly (development default not allowed)")
        if "@postgres:" in self.DATABASE_URL:
            problems.append("DATABASE_URL must point at the deployed database, not the docker-compose host")
        if problems:
            raise ValueError("Unsafe production configuration: " + "; ".join(problems))
        return self

    @property
    def cors_origins_list(self) -> List[str]:
        # Comma-separated; whitespace and trailing slashes are ignored so
        # "https://site.netlify.app/" still matches the browser Origin header.
        return [o.strip().rstrip("/") for o in self.CORS_ORIGINS.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
