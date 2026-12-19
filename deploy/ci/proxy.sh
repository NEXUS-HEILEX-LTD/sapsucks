#!/usr/bin/env bash
# Checks the proxy of a running production stack: from this machine, and as visitors with different
# addresses. OWNER_PASSWORD is the password of owner@example.com.
set -euo pipefail

fail() { echo "FAILED: $1" >&2; exit 1; }
expect() { # what, expected, actual
  [ "$2" = "$3" ] || fail "$1: expected '$2' but got '$3'"
  echo "ok: $1"
}
# Runs curl as one of the visitors, over IPv4 unless the arguments say -6.
visit() { # visitor, curl arguments
  local visitor=$1
  shift
  docker compose exec -T "$visitor" curl -4 --silent --insecure --connect-to "$DOMAIN:443:proxy:443" "$@"
}
status() { visit "$@" --output /dev/null --write-out '%{http_code}'; }
# Sends the same API call many times, every time claiming another address, and counts the refusals.
refused() { # visitor, times, call, IP version
  docker compose exec -T "$1" sh -c '
    for i in $(seq "$1"); do
      curl "-$3" --silent --insecure --connect-to "$4:443:proxy:443" --output /dev/null --write-out "%{http_code}\n" \
        --header "X-Forwarded-For: 203.0.113.$i" --json "{}" "https://$4/api/trpc/$2"
    done | grep -c 429 || true' sh "$2" "$3" "${4:-4}" "$DOMAIN"
}

echo "== HTTP redirects, HTTPS answers"
expect 'redirect' "301 https://$DOMAIN/sales/orders?page=2" \
  "$(curl --silent --output /dev/null --write-out '%{http_code} %{redirect_url}' "http://$DOMAIN/sales/orders?page=2")"
expect 'the app is ready' '{"status":"ready"}' "$(curl --silent --insecure "https://$DOMAIN/api/ready")"
expect 'another host name' 404 "$(curl --silent --insecure --output /dev/null --write-out '%{http_code}' https://127.0.0.1/)"

echo "== Only the proxy can be reached from outside"
expect 'containers with published ports' proxy \
  "$(docker compose ps --format '{{.Service}} {{.Ports}}' | grep -e '->' | cut -d' ' -f1 | sort -u)"
if curl --silent --output /dev/null http://localhost:8877/; then fail 'the app can be reached around the proxy'; fi

echo "== Visitors from outside of Docker keep their own address"
if [[ $(docker compose port proxy 443) == 127.0.0.1:* ]]; then
  echo 'skipped: on this runner, the proxy is published on 127.0.0.1 only, see runner-port-443.sh'
else
  # Another machine on the network, as a network namespace with its own addresses.
  sudo ip netns add outside
  sudo ip link add outside0 type veth peer name eth0 netns outside
  sudo ip address add 198.51.100.1/24 dev outside0
  sudo ip address add 2001:db8:1::1/64 dev outside0 nodad
  sudo ip link set outside0 up
  sudo ip -n outside address add 198.51.100.2/24 dev eth0
  sudo ip -n outside address add 2001:db8:1::2/64 dev eth0 nodad
  sudo ip -n outside link set eth0 up
  for server in 198.51.100.1 '[2001:db8:1::1]'; do
    expect "reaching the proxy at $server" 200 "$(sudo ip netns exec outside curl --silent --insecure --max-time 10 \
      --resolve "$DOMAIN:443:$server" --output /dev/null --write-out '%{http_code}' "https://$DOMAIN/api/ready")"
  done
  sleep 1
  log=$(docker compose logs --no-log-prefix proxy)
  for address in 198.51.100.2 2001:db8:1::2; do
    grep -q "\"ClientHost\":\"$address\"" <<< "$log" || fail "the proxy did not see $address"
    echo "ok: the proxy saw $address"
  done
fi

echo "== The app sees the address of the visitor, whatever the visitor claims"
token=$(visit visitor-c --json "{\"json\":{\"email\":\"owner@example.com\",\"password\":\"$OWNER_PASSWORD\"}}" \
  "https://$DOMAIN/api/trpc/auth.login" | jq -er .result.data.json.accessToken)
for version in 4 6; do
  expect "new recovery code over IPv$version" 200 "$(status visitor-c "-$version" \
    --header "Authorization: Bearer $token" --header 'X-Forwarded-For: 203.0.113.66' \
    --header 'X_Forwarded_For: 203.0.113.66' --header 'X-Real-Ip: 203.0.113.66' \
    --json "{\"json\":{\"currentPassword\":\"$OWNER_PASSWORD\"}}" "https://$DOMAIN/api/trpc/auth.rotateOwnerRecoveryCode")"
done
expect 'addresses in the audit log' \
  "$(docker inspect "$(docker compose ps --quiet visitor-c)" \
    --format '{{range .NetworkSettings.Networks}}{{println .IPAddress}}{{println .GlobalIPv6Address}}{{end}}' | grep . | sort)" \
  "$(docker compose exec -T db psql -X -tA -U sapsucks -d sapsucks \
    -c "SELECT DISTINCT ip_address FROM audit_logs WHERE action = 'OWNER_RECOVERY_CODE_ROTATED'" | sort)"

echo "== Sign-in, registration and recovery are limited, however they are written"
[ "$(refused visitor-a 30 'auth.login?batch=1')" -ge 5 ] || fail 'auth.login is not limited'
# The allowance is used up, so of three more requests at least one is refused if they count as well.
for call in 'auth.login' 'auth.register?batch=1' 'auth.recoverOwner?batch=1' 'auth.login,auth.me?batch=1' \
  'auth.me,auth.login?batch=1' 'auth.me%2Cauth.login?batch=1' 'auth%2Elogin' '%61uth.login'; do
  [ "$(refused visitor-a 3 "$call")" -ge 1 ] || fail "$call is not limited"
  echo "ok: $call"
done
[ "$(refused visitor-a 80 'auth.refresh')" -ge 5 ] || fail 'auth.refresh is not limited'
expect 'normal use by the same visitor' 401 "$(status visitor-a "https://$DOMAIN/api/trpc/auth.me?batch=1&input=%7B%7D")"
expect 'sign-in by another visitor' 0 "$(refused visitor-b 1 'auth.login?batch=1')"
# Visitors a and b are in the same IPv6 network, which counts as one visitor.
[ "$(refused visitor-a 30 'auth.login?batch=1' 6)" -ge 5 ] || fail 'auth.login is not limited over IPv6'
[ "$(refused visitor-b 3 'auth.login?batch=1' 6)" -ge 1 ] || fail 'a new IPv6 address gets around the limit'

echo "== One request cannot carry several sign-ins"
for call in 'auth.login,auth.login?batch=1' 'auth.login,auth.me,auth.recoverOwner?batch=1' 'auth.login%2Cauth.login?batch=1' \
  'auth.refresh,auth.refresh?batch=1'; do
  expect "$call" 403 "$(status visitor-b --json '{}' "https://$DOMAIN/api/trpc/$call")"
done
expect 'more than 20 calls of any kind' 400 "$(status visitor-b \
  "https://$DOMAIN/api/trpc/$(printf 'auth.me,%.0s' $(seq 20))auth.me?batch=1&input=%7B%7D")"
expect 'a doubly encoded name' 400 "$(status visitor-b --json '{}' "https://$DOMAIN/api/trpc/auth%252Elogin")"

echo "== Large requests are refused"
docker compose exec -T visitor-b sh -c 'head -c 2000000 /dev/zero > /tmp/large'
expect 'two megabytes' 413 "$(status visitor-b --data-binary @/tmp/large "https://$DOMAIN/api/trpc/auth.me")"
expect 'two megabytes without a declared size' 413 \
  "$(status visitor-b --http1.1 --header 'Transfer-Encoding: chunked' --data-binary @/tmp/large "https://$DOMAIN/api/trpc/auth.me")"

echo "== The access log leaves out what people search for"
visit visitor-c --output /dev/null "https://$DOMAIN/api/trpc/auth.me?input=private-search"
sleep 1
log=$(docker compose logs --no-log-prefix proxy)
grep -q '"RequestPath":"/api/trpc/auth.me' <<< "$log" || fail 'requests are not logged'
if grep -q private-search <<< "$log"; then fail 'the query string is logged'; fi

echo "== Changed limits apply at once"
cp deploy/proxy/routes.yml /tmp/routes.yml
sed -i 's/burst: 20$/burst: 1/' deploy/proxy/routes.yml
sleep 4
[ "$(refused visitor-c 5 'auth.login')" -ge 3 ] || fail 'the proxy still uses the old limits'
cp /tmp/routes.yml deploy/proxy/routes.yml
echo "ok: the new limit was used"
