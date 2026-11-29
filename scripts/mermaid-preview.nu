let launched = (
    ^sandbox
        --detach
        --init
        --publish 127.0.0.1::3000
        -- bun scripts/mermaid-preview.ts
)
let container = ($launched | str trim)
let published = (^docker port $container 3000/tcp)
let address = ($published | str trim)
print $"Mermaid preview: http://($address)/"
exec docker attach --no-stdin $container
