#!/bin/bash
cd "$(dirname "$0")"
exec ~/fnn-release/fnn -c config.yml -d .
