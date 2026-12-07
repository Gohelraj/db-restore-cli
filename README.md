# Database Restore CLI Tool

A comprehensive interactive CLI tool for restoring PostgreSQL databases from S3 backups or local dump files. Features automatic DBeaver integration, multi-environment support, and intelligent backup format detection.

## 🚀 Quick Start with Binary Release

Download the appropriate binary for your operating system from the [latest release](https://github.com/Gohelraj/db-restore-cli/releases/latest) and follow the setup instructions below.

### 📦 Download Binary

Choose the appropriate binary for your system:

| Platform | Download | Size |
|----------|----------|------|
| **Windows** | `db-restore-windows-x64.exe` | ~45MB |
| **Linux** | `db-restore-linux-x64` | ~42MB |
| **macOS (Intel)** | `db-restore-macos-x64` | ~43MB |
| **macOS (Apple Silicon)** | `db-restore-macos-arm64` | ~43MB |

### 📋 Prerequisites

Before using the tool, ensure you have:

1. **PostgreSQL client tools** installed (`psql`, `pg_restore`, `pg_isready`), **or** Docker, to restore into a container with `--docker`

2. **AWS credentials** (for S3 restores): a profile in `~/.aws/config` or `~/.aws/credentials`. The [AWS CLI](https://aws.amazon.com/cli/) is only needed for automatic SSO login (`aws sso login`).

3. **PostgreSQL server** running and accessible (not needed with `--docker`)

### ⚙️ Setup Instructions

#### Windows Setup

1. **Download the binary:**
   ```cmd
   # Download db-restore-windows-x64.exe from releases
   ```

2. **Set environment variables (required):**
   ```cmd
   # PostgreSQL Configuration (Required)
   setx PG_USER postgres
   setx PG_PASSWORD your_postgres_password
   setx PG_HOST localhost
   setx PG_PORT 5432
   
   # AWS S3 Configuration (Required for S3 restore)
   setx S3_BUCKET_DEV your-dev-bucket-name
   setx S3_BUCKET_STAGE your-stage-bucket-name
   setx S3_BUCKET_PROD your-prod-bucket-name
   setx AWS_REGION_DEV ap-south-1
   setx AWS_REGION_STAGE eu-south-1
   setx AWS_REGION_PROD eu-south-1
   
   # Or set via PowerShell
   [Environment]::SetEnvironmentVariable("PG_USER", "postgres", "User")
   [Environment]::SetEnvironmentVariable("PG_PASSWORD", "your_password", "User")
   [Environment]::SetEnvironmentVariable("PG_HOST", "localhost", "User")
   [Environment]::SetEnvironmentVariable("PG_PORT", "5432", "User")
   
   # AWS S3 via PowerShell
   [Environment]::SetEnvironmentVariable("S3_BUCKET_DEV", "your-dev-bucket", "User")
   [Environment]::SetEnvironmentVariable("S3_BUCKET_STAGE", "your-stage-bucket", "User")
   [Environment]::SetEnvironmentVariable("S3_BUCKET_PROD", "your-prod-bucket", "User")
   [Environment]::SetEnvironmentVariable("AWS_REGION_DEV", "ap-south-1", "User")
   [Environment]::SetEnvironmentVariable("AWS_REGION_STAGE", "eu-south-1", "User")
   [Environment]::SetEnvironmentVariable("AWS_REGION_PROD", "eu-south-1", "User")
   ```

3. **Run the tool:**
   ```cmd
   db-restore-windows-x64.exe
   ```

#### Linux Setup

1. **Download and make executable:**
   ```bash
   # Download the binary
   wget https://github.com/Gohelraj/db-restore-cli/releases/latest/download/db-restore-linux-x64
   
   # Make executable
   chmod +x db-restore-linux-x64
   ```

2. **Set environment variables:**
   ```bash
   # PostgreSQL Configuration (Required)
   export PG_USER=postgres
   export PG_PASSWORD=your_postgres_password
   export PG_HOST=localhost
   export PG_PORT=5432
   
   # AWS S3 Configuration (Required for S3 restore)
   export S3_BUCKET_DEV=your-dev-bucket-name
   export S3_BUCKET_STAGE=your-stage-bucket-name
   export S3_BUCKET_PROD=your-prod-bucket-name
   export AWS_REGION_DEV=ap-south-1
   export AWS_REGION_STAGE=eu-south-1
   export AWS_REGION_PROD=eu-south-1
   
   # Make permanent by adding to ~/.bashrc or ~/.zshrc
   echo 'export PG_USER=postgres' >> ~/.bashrc
   echo 'export PG_PASSWORD=your_password' >> ~/.bashrc
   echo 'export PG_HOST=localhost' >> ~/.bashrc
   echo 'export PG_PORT=5432' >> ~/.bashrc
   
   # AWS S3 variables (for S3 restore)
   echo 'export S3_BUCKET_DEV=your-dev-bucket-name' >> ~/.bashrc
   echo 'export S3_BUCKET_STAGE=your-stage-bucket-name' >> ~/.bashrc
   echo 'export S3_BUCKET_PROD=your-prod-bucket-name' >> ~/.bashrc
   echo 'export AWS_REGION_DEV=ap-south-1' >> ~/.bashrc
   echo 'export AWS_REGION_STAGE=eu-south-1' >> ~/.bashrc
   echo 'export AWS_REGION_PROD=eu-south-1' >> ~/.bashrc
   
   source ~/.bashrc
   ```

3. **Run the tool:**
   ```bash
   ./db-restore-linux-x64
   ```

#### macOS Setup

1. **Download and make executable:**
   ```bash
   # For Intel Macs
   wget https://github.com/Gohelraj/db-restore-cli/releases/latest/download/db-restore-macos-x64
   chmod +x db-restore-macos-x64
   
   # For Apple Silicon Macs
   wget https://github.com/Gohelraj/db-restore-cli/releases/latest/download/db-restore-macos-arm64
   chmod +x db-restore-macos-arm64
   ```

2. **Set environment variables:**
   ```bash
   # PostgreSQL Configuration (Required)
   export PG_USER=postgres
   export PG_PASSWORD=your_postgres_password
   export PG_HOST=localhost
   export PG_PORT=5432
   
   # AWS S3 Configuration (Required for S3 restore)
   export S3_BUCKET_DEV=your-dev-bucket-name
   export S3_BUCKET_STAGE=your-stage-bucket-name
   export S3_BUCKET_PROD=your-prod-bucket-name
   export AWS_REGION_DEV=ap-south-1
   export AWS_REGION_STAGE=eu-south-1
   export AWS_REGION_PROD=eu-south-1
   
   # Make permanent by adding to ~/.zshrc (macOS default)
   echo 'export PG_USER=postgres' >> ~/.zshrc
   echo 'export PG_PASSWORD=your_password' >> ~/.zshrc
   echo 'export PG_HOST=localhost' >> ~/.zshrc
   echo 'export PG_PORT=5432' >> ~/.zshrc
   
   # AWS S3 variables (for S3 restore)
   echo 'export S3_BUCKET_DEV=your-dev-bucket-name' >> ~/.zshrc
   echo 'export S3_BUCKET_STAGE=your-stage-bucket-name' >> ~/.zshrc
   echo 'export S3_BUCKET_PROD=your-prod-bucket-name' >> ~/.zshrc
   echo 'export AWS_REGION_DEV=ap-south-1' >> ~/.zshrc
   echo 'export AWS_REGION_STAGE=eu-south-1' >> ~/.zshrc
   echo 'export AWS_REGION_PROD=eu-south-1' >> ~/.zshrc
   
   source ~/.zshrc
   ```

3. **Run the tool:**
   ```bash
   # For Intel Macs
   ./db-restore-macos-x64
   
   # For Apple Silicon Macs
   ./db-restore-macos-arm64
   ```

### 🎯 How to Use

1. **Start the tool** by running the binary. On first run, a setup wizard stores your settings in `~/.db-restore/config.json`. Run `db-restore --config` to change them later.
2. **Choose source**: Cloud (S3), Local File, **repeat a recent restore**, or **clean up old restores**.
3. **Choose target**: your configured PostgreSQL server, or a **throwaway Docker container**. The container's PostgreSQL version is matched to the dump automatically.
4. **Follow the prompts**: pick the AWS profile, environment, service and backup (the latest is marked ⭐), then set the database options and confirm.

Downloads stream to disk with a progress bar. An interrupted download resumes where it stopped the next time you run the same restore.

### 🤖 Non-interactive / scripted use

Every prompt has a matching flag. Without a terminal (or with `--non-interactive`), the tool fails rather than prompting.

```bash
db-restore --env dev --profile dev --service orders --latest --yes      # newest backup, generated DB name
db-restore --file ./orders.dump --db orders_copy --docker --yes          # local dump into a container
db-restore --env dev --service orders --latest --db orders --mode replace --yes
db-restore --repeat-last --latest                                        # redo last restore with a fresh backup
db-restore history                                                       # recent restores
db-restore cleanup --older-than 14d                                      # drop old restored DBs / containers
db-restore --help                                                        # all flags
```

Replacing a database that looks like production asks you to type the database name first. A database looks like production when the environment is `prod`, its name contains `prod`, or the server is not on localhost. In scripts, pass `--confirm <db name>` instead.

### 🔐 Password storage

The PostgreSQL password is never written to the config file in plain text. It is kept in the **macOS Keychain**, **libsecret** (`secret-tool`) on Linux, or encrypted with **Windows DPAPI**. Without any of those, it goes in `~/.pgpass` (mode 600). Passwords saved in plain text by older versions are moved automatically on first run. `PG_PASSWORD` / `PGPASSWORD` environment variables still take precedence.

### 🧹 Cleanup

`db-restore cleanup` lists databases this tool created, using the restore history or the generated name pattern (`dev_service_2025_01_31`, `service_local_2025_01_31`). It also lists Docker containers the tool created. Each entry shows its size and age. Select entries with Space, then press Enter. Their DBeaver connections are removed too.

### ⬆️ Updates

At most once a day, the tool checks GitHub for a newer release and prints a notice when one exists. Disable this with `--no-update-check` or `DB_RESTORE_NO_UPDATE_CHECK=1`. Check your installed version with `db-restore --version`.

### 💡 Example Usage

**For S3 Backups:**
```bash
# 1. Run the tool
./db-restore-linux-x64

# 2. Select "Cloud (AWS S3)"
# 3. Choose AWS profile: "dev"
# 4. Select environment: "DEV" 
# 5. Pick service: "user-service"
# 6. Choose backup: "user-service-2024-01-15.tar.gz"
# 7. Select: "Create new database with date suffix"
# 8. ✅ Database restored: "dev_user_service_2024_01_15"
```

**For Local Files:**
```bash
# 1. Run the tool
./db-restore-linux-x64

# 2. Select "Local File"
# 3. Enter path: "/path/to/backup.sql"
# 4. Choose database option
# 5. ✅ Database restored successfully
```

## 🔧 Supported Features

- **Multiple backup formats**: `.sql`, `.sql.gz`, `.dump`, `.tar`, `.tar.gz`, `.tgz`, and pg_dump directory format. The format is detected from file contents, not the extension.
- **S3 integration**: streaming, resumable downloads with progress, using AWS SSO or standard profiles
- **Docker target**: restore into a version-matched `postgres:<major>-alpine` container, so no local PostgreSQL is needed
- **DBeaver integration**: connections are created automatically, with the password saved in DBeaver's own encrypted `credentials-config.json` (never in plain text), so restored databases open without a prompt. Use `--no-dbeaver-password` to skip saving it. Close DBeaver during a restore, or it may overwrite the new connection when it exits.
- **Multi-environment support**: dev, staging, production, with a typed confirmation before production-like drops
- **Interactive or scripted**: arrow-key menus, or flags for every option
- **History & cleanup**: repeat recent restores and remove old ones
- **Database flexibility**: create new, replace existing, or restore into existing databases
- **Restore logs**: full `pg_restore`/`psql` output saved to `~/.db-restore/logs/`

## 🐛 Common Issues & Solutions

### DBeaver Asks for a Password
This happens when the restore ran with `--no-dbeaver-password`, or when DBeaver's credentials file can't be read (for example, a master password is set). The restore output says which. To fix it:
1. Right-click the connection in DBeaver
2. Select "Edit Connection" 
3. Enter your PostgreSQL password
4. Click "Test Connection" → "OK"

### Environment Variables Not Set
```bash
# Check if variables are set
echo $PG_USER

# If empty, set them again and restart terminal
```

### PostgreSQL Connection Failed
```bash
# Test PostgreSQL connection
psql -h localhost -p 5432 -U postgres -c "SELECT 1"

# If fails, check if PostgreSQL is running
# Windows: Check services
# Linux/macOS: sudo systemctl status postgresql
```

## 📖 Complete Documentation

For detailed information including:
- Development setup and source installation
- Advanced configuration options
- Comprehensive troubleshooting guide
- Building from source
- Contributing guidelines

See: **[DOCUMENTATION.md](DOCUMENTATION.md)**

## 🆘 Support

**Need help?**
1. Check [Common Issues](#-common-issues--solutions) above
2. Review the [complete documentation](DOCUMENTATION.md)
3. [Open an issue](https://github.com/Gohelraj/db-restore-cli/issues) with:
   - Your operating system
   - PostgreSQL version
   - Complete error message
   - Steps to reproduce

## 📄 License

This project is licensed under the [MIT License](LICENSE).

## 🔗 Links

- **[Download Latest Release](https://github.com/Gohelraj/db-restore-cli/releases/latest)**
- **[Complete Documentation](DOCUMENTATION.md)**
- **[Report Issues](https://github.com/Gohelraj/db-restore-cli/issues)**
- **[Source Code](https://github.com/Gohelraj/db-restore-cli)**

---

**Quick Reference:**
- Windows: `db-restore-windows-x64.exe`
- Linux: `./db-restore-linux-x64` 
- macOS Intel: `./db-restore-macos-x64`
- macOS Apple Silicon: `./db-restore-macos-arm64`

*Remember to set PostgreSQL environment variables before running!*
