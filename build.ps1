pushd .\source

web-ext build `
	-n "youtube-feed-bookmark-{version}.zip" `
	-a "..\bin\" `
	--overwrite-dest

popd
