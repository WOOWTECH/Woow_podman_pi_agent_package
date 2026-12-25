# shellcheck shell=bash
# scripts/render-args.sh: values computed from ~/.config/pi-agent/pi-agent.env.
# Sourced by scripts/install.sh and tests/dryrun.sh, so CI renders exactly what a
# host gets. render_args <envfile>: QL_ENV is loaded; sets RENDER_ARGS=(KEY=VALUE...).
render_args() {
  local tools tz level
  tz=$(ql_env_get PI_TZ)
  ql_assert_match PI_TZ "$tz" '[A-Za-z][A-Za-z0-9_+/-]*'
  # An env file from before PI_LOG_LEVEL existed keeps the level the unit always had.
  level=$(ql_env_get PI_LOG_LEVEL info)
  ql_assert_match PI_LOG_LEVEL "$level" 'error|warn|info|debug'
  # Missing = the slim image (the default since 0.12.0-r16). Every env file written by
  # install.sh carries the key, so an existing host keeps the variant it chose.
  tools=$(ql_env_get PI_VIDEO_TOOLS false)
  # shellcheck disable=SC2034 # RENDER_ARGS is read by the caller
  case $tools in
    true) RENDER_ARGS=(PI_LOG_LEVEL="$level" PI_IMAGE_VARIANT= PI_VIDEO_PIPELINE_ENABLED=true) ;;
    false) RENDER_ARGS=(PI_LOG_LEVEL="$level" PI_IMAGE_VARIANT=-slim PI_VIDEO_PIPELINE_ENABLED=false) ;;
    *) ql_die "PI_VIDEO_TOOLS must be true or false (got '$tools')" ;;
  esac
}
