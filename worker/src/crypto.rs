use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::{
    URL_SAFE_NO_PAD, STANDARD,
};
use base64::Engine;
use hmac::{Hmac, Mac};
use sha2::Sha256;
use subtle::ConstantTimeEq;

use crate::api::random_bytes;

const VERSION: &str = "v1";
const IV_LENGTH: usize = 12;
const TAG_LENGTH: usize = 16;

type HmacSha256 = Hmac<Sha256>;

fn decode_key(key_base64: &str) -> Result<[u8; 32], String> {
    let trimmed = key_base64.trim();
    let decoded = STANDARD
        .decode(trimmed)
        .or_else(|_| base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(trimmed))
        .map_err(|_| "TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key.".to_string())?;
    if decoded.len() != 32 {
        return Err("TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key.".to_string());
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&decoded);
    Ok(key)
}

/// AES-256-GCM encryption matching the TypeScript `v1.<iv>.<tag>.<ct>` format.
pub fn encrypt_secret(plaintext: &str, key_base64: &str) -> Result<String, String> {
    let key = decode_key(key_base64)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "invalid key".to_string())?;
    let iv_bytes = random_bytes(IV_LENGTH);
    let nonce = Nonce::from_slice(&iv_bytes);
    let sealed = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|_| "Could not encrypt secret.".to_string())?;
    if sealed.len() < TAG_LENGTH {
        return Err("Could not encrypt secret.".to_string());
    }
    let split = sealed.len() - TAG_LENGTH;
    let ciphertext = &sealed[..split];
    let tag = &sealed[split..];
    Ok(format!(
        "{}.{}.{}.{}",
        VERSION,
        URL_SAFE_NO_PAD.encode(iv_bytes),
        URL_SAFE_NO_PAD.encode(tag),
        URL_SAFE_NO_PAD.encode(ciphertext)
    ))
}

pub fn decrypt_secret(payload: &str, key_base64: &str) -> Result<String, String> {
    let key = decode_key(key_base64)?;
    let parts: Vec<&str> = payload.split('.').collect();
    if parts.len() != 4 || parts[0] != VERSION {
        return Err("Unsupported encrypted payload.".to_string());
    }
    let iv = URL_SAFE_NO_PAD
        .decode(parts[1])
        .map_err(|_| "Malformed encrypted payload.".to_string())?;
    let tag = URL_SAFE_NO_PAD
        .decode(parts[2])
        .map_err(|_| "Malformed encrypted payload.".to_string())?;
    let ciphertext = URL_SAFE_NO_PAD
        .decode(parts[3])
        .map_err(|_| "Malformed encrypted payload.".to_string())?;
    if iv.len() != IV_LENGTH || tag.len() != TAG_LENGTH {
        return Err("Malformed encrypted payload.".to_string());
    }
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "invalid key".to_string())?;
    let nonce = Nonce::from_slice(&iv);
    let mut combined = Vec::with_capacity(ciphertext.len() + TAG_LENGTH);
    combined.extend_from_slice(&ciphertext);
    combined.extend_from_slice(&tag);
    let plaintext = cipher
        .decrypt(nonce, combined.as_slice())
        .map_err(|_| "Malformed encrypted payload.".to_string())?;
    String::from_utf8(plaintext).map_err(|_| "Malformed encrypted payload.".to_string())
}

pub fn safe_equal(left: &str, right: &str) -> bool {
    let a = left.as_bytes();
    let b = right.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    bool::from(a.ct_eq(b))
}

pub fn b64url_encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn b64url_decode(value: &str) -> Option<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(value).ok()
}

pub fn hmac_sha256_b64url(secret: &str, message: &str) -> String {
    let mut mac =
        <HmacSha256 as Mac>::new_from_slice(secret.as_bytes())
            .expect("HMAC accepts any key length");
    mac.update(message.as_bytes());
    URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
}
