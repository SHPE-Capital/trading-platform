#!/bin/bash
#SBATCH -J rm9-stage-full
#SBATCH --account=dream_team
#SBATCH --qos=dream_team
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=2
#SBATCH --mem=8gb
#SBATCH --time=24:00:00
#SBATCH --output=/blue/dream_team/juancavallin/momentum/rm9-full-01/logs/%x-%j.log
# Resumable: completed units are reused, so resubmit this script after a timeout.
set -eo pipefail
module load conda
source activate /blue/dream_team/juancavallin/envs/rm9
cd /blue/dream_team/juancavallin/momentum/research-python-rm9
export NUMBA_CACHE_DIR=/tmp/$USER-numba; mkdir -p "$NUMBA_CACHE_DIR"
source ~/.alpaca_env
export ALPACA_DATA_REQUESTS_PER_MINUTE=3000
exec python -u scripts/momentum/rm9.py stage --mode full --approximate-master --pull-workers 2 \
  --root /blue/dream_team/juancavallin/momentum/rm9-full-01 \
  --archive /blue/dream_team/juancavallin/momentum/rm9-full-data
