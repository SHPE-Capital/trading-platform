#!/bin/bash
#SBATCH --job-name=sqlite-test
#SBATCH --account=dream_team
#SBATCH --qos=dream_team
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=1
#SBATCH --mem=4gb
#SBATCH --time=00:15:00
#SBATCH --output=/blue/dream_team/juancavallin/momentum/logs/%x-%j.log
M=/blue/dream_team/juancavallin/momentum
module load conda
source activate /blue/dream_team/juancavallin/envs/rm9
cat > /tmp/$USER-sq.py <<'PY'
import sqlite3, sys, faulthandler; faulthandler.enable()
path, mm = sys.argv[1], int(sys.argv[2])
db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
print("sqlite", sqlite3.sqlite_version, "default mmap_size", db.execute("pragma mmap_size").fetchone())
db.execute(f"pragma mmap_size={mm}")
n = sum(1 for _ in db.execute("select feed,timeframe,adjustment,symbol,period,file,rows,win_start,win_end,complete from units"))
print("OK rows", n, "mmap", mm)
PY
echo "== blue, default"; python /tmp/$USER-sq.py $M/store/archive_manifest.sqlite -1 2>&1 | tail -4 | cut -c1-200; echo "exit=${PIPESTATUS[0]}"
echo "== blue, mmap_size=0"; python /tmp/$USER-sq.py $M/store/archive_manifest.sqlite 0 2>&1 | tail -4 | cut -c1-200; echo "exit=${PIPESTATUS[0]}"
cp $M/store/archive_manifest.sqlite /tmp/$USER-man.sqlite
echo "== local copy, default"; python /tmp/$USER-sq.py /tmp/$USER-man.sqlite -1 2>&1 | tail -4 | cut -c1-200; echo "exit=${PIPESTATUS[0]}"
rm -f /tmp/$USER-man.sqlite
