#!/usr/bin/env bash
set -euo pipefail

ANGRISTAN_REPO="https://github.com/angristan/pi-extensions.git"
ANGRISTAN_REF="main"
ANGRISTAN_EXTENSIONS=(
	accent-color
	background-jobs
	better-native-pi
	code-blocks
	hyperlinks
	image-store
	overlay-stack
	turn-separator
	turn-stats
	working-timer
)
KAUSH_REPO="https://github.com/kaushikgopal/pi-kaush.git"
KAUSH_REF="main"
KAUSH_EXTENSIONS=(
	pi-welcome-screen
)
NO_ANSI_REPO="https://github.com/baggiiiie/pi-stuff.git"
NO_ANSI_REF="main"
NO_ANSI_PACKAGES=(
	no-ansi
)
RICHARD_REPO="https://github.com/richardgill/pi-extensions.git"
RICHARD_REF="main"
RICHARD_EXTENSIONS=(
	pi-up-history
	preset
)
LOVELY_REPO="https://github.com/xl0/pi-lovely-dev-tools.git"
LOVELY_REF="master"
LOVELY_FILES=(
	entries.ts
	llm-stats.ts
	schema.ts
	show-context.ts
	show-sysprompt.ts
)
SSWEENS_REPO="https://github.com/ssweens/pi-packages.git"
SSWEENS_REF="main"
SSWEENS_PACKAGES=(
	pi-multi-pass
)
TOOL_DISPLAY_REPO="https://github.com/nicobailon/pi-tool-display.git"
TOOL_DISPLAY_REF="fca8c858a0989b63eba18ab935f3d8ed78354c3a"
WEB_TOOLS_REPO="https://github.com/dmmulroy/pi-web-tools.git"
WEB_TOOLS_REF="1590727735e383a741bb03b5a7ce460eb6717b14"

usage() {
	printf 'Usage: %s [--pi-web-tools] [--dry-run]\n' "$(basename "$0")"
}

dry_run=false
web_tools_only=false
for option in "$@"; do
	case "$option" in
		--dry-run) dry_run=true ;;
		--pi-web-tools) web_tools_only=true ;;
		-h|--help) usage; exit 0 ;;
		*) usage >&2; exit 2 ;;
	esac
done

script_dir="$(cd "$(dirname "$0")" && pwd)"
repo_root="$(git -C "$script_dir" rev-parse --show-toplevel)"
targets=()
for extension in "${ANGRISTAN_EXTENSIONS[@]}"; do
	targets+=("extensions/$extension")
done
for extension in "${KAUSH_EXTENSIONS[@]}"; do
	targets+=("extensions/$extension")
done
for package in "${NO_ANSI_PACKAGES[@]}"; do
	targets+=("extensions/$package")
done
for extension in "${RICHARD_EXTENSIONS[@]}"; do
	targets+=("extensions/$extension")
done
targets+=("extensions/inspect-diagnostics")
for package in "${SSWEENS_PACKAGES[@]}"; do
	targets+=("extensions/$package")
done
targets+=("extensions/pi-tool-display")
if [[ "$web_tools_only" == true ]]; then
	targets=()
fi
targets+=("extensions/pi-web-tools" ":(exclude)extensions/pi-web-tools/vendor" ":(exclude)extensions/pi-web-tools/VENDORED.md")

if [[ "$dry_run" == false ]]; then
	changes="$(git -C "$repo_root" status --short --untracked-files=all -- "${targets[@]}")"
	if [[ -n "$changes" ]]; then
		printf 'Refusing to overwrite uncommitted vendored-extension changes:\n%s\n' "$changes" >&2
		exit 1
	fi
fi

temp_dir="$(mktemp -d "${TMPDIR:-/tmp}/pi-extensions.XXXXXX")"
trap 'rm -rf "$temp_dir"' EXIT

rsync_args=(-rlpc --delete --exclude node_modules --itemize-changes)
if [[ "$dry_run" == true ]]; then
	rsync_args+=(--dry-run)
	printf 'Dry run\n'
else
	printf 'Updating vendored extensions\n'
fi

# Prepare the pinned source and dependencies before touching the installed copy.
web_tools_source="$temp_dir/pi-web-tools"
web_tools_target="$repo_root/extensions/pi-web-tools"
git init --quiet "$web_tools_source"
git -C "$web_tools_source" fetch --quiet --depth 1 "$WEB_TOOLS_REPO" "$WEB_TOOLS_REF"
git -C "$web_tools_source" checkout --quiet --detach FETCH_HEAD
git -C "$web_tools_source" apply "$web_tools_target/vendor/pdf-warnings.patch"
if [[ "$dry_run" == false ]]; then
	(cd "$web_tools_source" && npm ci --omit=dev --omit=peer --ignore-scripts --no-audit --no-fund)
fi

sync_pi_web_tools() {
	printf '\n%s@%s\n\n[pi-web-tools]\n' "$WEB_TOOLS_REPO" "$WEB_TOOLS_REF"
	# macOS openrsync reports timestamp-only differences for every fresh checkout.
	rsync "${rsync_args[@]}" --exclude /.git --exclude /vendor --exclude /VENDORED.md --exclude /.traces \
		"$web_tools_source/" "$web_tools_target/" | awk '$1 !~ /^[.]f[.][.]T[.]+$/'
	if [[ "$dry_run" == false ]]; then
		rsync -rlpc --delete "$web_tools_source/node_modules/" "$web_tools_target/node_modules/"
	fi
}

if [[ "$web_tools_only" == true ]]; then
	sync_pi_web_tools
	exit 0
fi

git clone --quiet --depth 1 --branch "$ANGRISTAN_REF" "$ANGRISTAN_REPO" "$temp_dir/angristan"
git clone --quiet --depth 1 --branch "$KAUSH_REF" "$KAUSH_REPO" "$temp_dir/kaush"
git clone --quiet --depth 1 --branch "$NO_ANSI_REF" "$NO_ANSI_REPO" "$temp_dir/no-ansi"
git clone --quiet --depth 1 --branch "$RICHARD_REF" "$RICHARD_REPO" "$temp_dir/richard"
git clone --quiet --depth 1 --branch "$LOVELY_REF" "$LOVELY_REPO" "$temp_dir/lovely"
git clone --quiet --depth 1 --branch "$SSWEENS_REF" "$SSWEENS_REPO" "$temp_dir/ssweens"
git init --quiet "$temp_dir/tool-display"
git -C "$temp_dir/tool-display" fetch --quiet --depth 1 "$TOOL_DISPLAY_REPO" "$TOOL_DISPLAY_REF"
git -C "$temp_dir/tool-display" checkout --quiet --detach FETCH_HEAD
# Validate and apply the local Pi/macOS fixes before updating any vendor trees.
git -C "$temp_dir/tool-display" apply --check "$repo_root/extensions/pi-tool-display/vendor/pi-compat.patch"
git -C "$temp_dir/tool-display" apply "$repo_root/extensions/pi-tool-display/vendor/pi-compat.patch"
angristan_commit="$(git -C "$temp_dir/angristan" rev-parse --short HEAD)"
kaush_commit="$(git -C "$temp_dir/kaush" rev-parse --short HEAD)"
no_ansi_commit="$(git -C "$temp_dir/no-ansi" rev-parse --short HEAD)"
richard_commit="$(git -C "$temp_dir/richard" rev-parse --short HEAD)"
lovely_commit="$(git -C "$temp_dir/lovely" rev-parse --short HEAD)"
ssweens_commit="$(git -C "$temp_dir/ssweens" rev-parse --short HEAD)"
tool_display_commit="$(git -C "$temp_dir/tool-display" rev-parse --short HEAD)"

for extension in "${ANGRISTAN_EXTENSIONS[@]}"; do
	source_dir="$temp_dir/angristan/extensions/$extension"
	if [[ ! -d "$source_dir" ]]; then
		printf 'Missing upstream extension: extensions/%s\n' "$extension" >&2
		exit 1
	fi
done
for extension in "${KAUSH_EXTENSIONS[@]}"; do
	source_dir="$temp_dir/kaush/extensions/$extension"
	if [[ ! -d "$source_dir" ]]; then
		printf 'Missing upstream extension: extensions/%s\n' "$extension" >&2
		exit 1
	fi
done
for package in "${NO_ANSI_PACKAGES[@]}"; do
	source_dir="$temp_dir/no-ansi/packages/$package"
	if [[ ! -d "$source_dir" ]]; then
		printf 'Missing upstream package: packages/%s\n' "$package" >&2
		exit 1
	fi
done
for extension in "${RICHARD_EXTENSIONS[@]}"; do
	source_dir="$temp_dir/richard/extensions/$extension"
	if [[ ! -d "$source_dir" ]]; then
		printf 'Missing upstream extension: extensions/%s\n' "$extension" >&2
		exit 1
	fi
done
preset_config_version="$(node -p "require('$temp_dir/richard/packages/pi-config/package.json').version")"
preset_zod_version="$(node -p "require('$temp_dir/richard/extensions/preset/package.json').dependencies.zod")"
for file in "${LOVELY_FILES[@]}"; do
	if [[ ! -f "$temp_dir/lovely/extensions/lovely-dev-tools/$file" ]]; then
		printf 'Missing lovely-dev-tools file: %s\n' "$file" >&2
		exit 1
	fi
done
for package in "${SSWEENS_PACKAGES[@]}"; do
	source_dir="$temp_dir/ssweens/$package"
	if [[ ! -d "$source_dir" ]]; then
		printf 'Missing upstream package: %s\n' "$package" >&2
		exit 1
	fi
done

sync_pi_web_tools
printf '\n%s@%s\n' "$ANGRISTAN_REPO" "$angristan_commit"
for extension in "${ANGRISTAN_EXTENSIONS[@]}"; do
	printf '\n[%s]\n' "$extension"
	rsync "${rsync_args[@]}" \
		"$temp_dir/angristan/extensions/$extension/" \
		"$repo_root/extensions/$extension/"
done

printf '\n%s@%s\n' "$KAUSH_REPO" "$kaush_commit"
for extension in "${KAUSH_EXTENSIONS[@]}"; do
	printf '\n[%s]\n' "$extension"
	rsync "${rsync_args[@]}" \
		"$temp_dir/kaush/extensions/$extension/" \
		"$repo_root/extensions/$extension/"
done

printf '\n%s@%s\n' "$NO_ANSI_REPO" "$no_ansi_commit"
for package in "${NO_ANSI_PACKAGES[@]}"; do
	printf '\n[%s]\n' "$package"
	rsync "${rsync_args[@]}" \
		"$temp_dir/no-ansi/packages/$package/" \
		"$repo_root/extensions/$package/"
done

printf '\n%s@%s\n' "$RICHARD_REPO" "$richard_commit"
for extension in "${RICHARD_EXTENSIONS[@]}"; do
	printf '\n[%s]\n' "$extension"
	rsync "${rsync_args[@]}" \
		"$temp_dir/richard/extensions/$extension/" \
		"$repo_root/extensions/$extension/"
done
if [[ "$dry_run" == false ]]; then
	npm install --prefix "$repo_root/extensions/preset" \
		--no-save --omit=dev --omit=peer --ignore-scripts --package-lock=false --no-audit --no-fund \
		"@richardgill/pi-config@$preset_config_version" "zod@$preset_zod_version"
fi

printf '\n%s@%s\n\n[inspect-diagnostics]\n' "$LOVELY_REPO" "$lovely_commit"
for file in "${LOVELY_FILES[@]}"; do
	rsync "${rsync_args[@]}" \
		"$temp_dir/lovely/extensions/lovely-dev-tools/$file" \
		"$repo_root/extensions/inspect-diagnostics/$file"
done
rsync "${rsync_args[@]}" "$temp_dir/lovely/LICENSE" "$repo_root/extensions/inspect-diagnostics/LICENSE"

printf '\n%s@%s\n' "$SSWEENS_REPO" "$ssweens_commit"
for package in "${SSWEENS_PACKAGES[@]}"; do
	printf '\n[%s]\n' "$package"
	rsync "${rsync_args[@]}" \
		"$temp_dir/ssweens/$package/" \
		"$repo_root/extensions/$package/"
done

printf '\n%s@%s\n\n[pi-tool-display]\n' "$TOOL_DISPLAY_REPO" "$tool_display_commit"
rsync "${rsync_args[@]}" \
	--exclude .git --exclude config.json --exclude VENDORED.md --exclude vendor \
	"$temp_dir/tool-display/" \
	"$repo_root/extensions/pi-tool-display/"

if [[ "$dry_run" == false ]]; then
	printf '\nUpdated files:\n'
	git -C "$repo_root" diff --stat -- "${targets[@]}"
fi
