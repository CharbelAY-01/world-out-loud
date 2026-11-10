`laptop-ca.pem` is copied here by `scripts/windows/build-android.ps1` from `certs/share/WorldOutLoud-LocalDevCA.crt`
(the laptop's local development CA — PUBLIC certificate only; never the private key). It is gitignored because
each laptop has its own CA. Without it the app only trusts certificates in the phone's system store.
