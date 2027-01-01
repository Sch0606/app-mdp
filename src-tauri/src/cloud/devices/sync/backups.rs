use super::*;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub(crate) struct Point {
    day_utc: String,
    revision: String,
    epoch: String,
    sha256: String,
    #[serde(skip_serializing)]
    document: Option<String>,
}

#[derive(Deserialize)]
struct History {
    points: Vec<Point>,
}

impl Point {
    fn valid(&self, state: &State, q: &Queue) -> bool {
        let day = self.day_utc.as_bytes();
        day.len() == 10
            && day.iter().enumerate().all(|(i, b)| {
                if matches!(i, 4 | 7) {
                    *b == b'-'
                } else {
                    b.is_ascii_digit()
                }
            })
            && self.epoch == state.epoch.to_string()
            && self
                .revision
                .parse::<u64>()
                .is_ok_and(|v| v > 0 && v <= q.revision)
            && self.sha256.len() == 64
            && self.sha256.bytes().all(|b| b.is_ascii_hexdigit())
    }
}

pub(in crate::cloud::devices) fn points(
    g: &Gateway<'_>,
    state: &State,
    q: &Queue,
) -> Result<Vec<Point>> {
    state.admin(&g.device.public.id)?;
    let history: History = g.signed("points", state.head, (), None)?;
    if history.points.len() > 7
        || history
            .points
            .iter()
            .any(|p| p.document.is_some() || !p.valid(state, q))
    {
        return Err(Error::Stale);
    }
    Ok(history.points)
}

pub(in crate::cloud::devices) fn restore(
    g: &Gateway<'_>,
    state: &State,
    q: &Queue,
    local: &AppState,
    lock: u64,
    chosen: Point,
) -> Result<bool> {
    state.admin(&g.device.public.id)?;
    if q.joining
        || q.paused
        || q.dirty(local, lock)?
        || !chosen.valid(state, q)
        || chosen.document.is_some()
    {
        return Err(Error::Stale);
    }
    let mut history: History = g.signed("point", state.head, &chosen.day_utc, None)?;
    let [point] = history.points.as_mut_slice() else {
        return Err(Error::Invalid);
    };
    let data = point.document.take().ok_or(Error::Invalid)?;
    if *point != chosen || data.len() > 5592408 {
        return Err(Error::Stale);
    }
    let bytes = STANDARD.decode(data).map_err(|_| Error::Corrupt)?;
    if HEXLOWER.encode(&Sha256::digest(&bytes)) != chosen.sha256 {
        return Err(Error::Corrupt);
    }
    // Refuser une restauration si une autre machine a publié pendant la sélection.
    let latest = pull(g, state, local, lock, q)?;
    if !latest.conditional
        || latest.reply.document.is_some()
        || latest.reply.revision != q.revision.to_string()
        || latest.reply.digest != q.digest
    {
        return Err(Error::Stale);
    }
    let key = g.client().open_current(&g.journal.borrow(), state)?;
    let context = SyncContext {
        project: g.scope.project,
        owner: g.scope.account,
        vault: g.scope.vault,
        epoch: state.epoch,
        revision: chosen.revision.parse().map_err(|_| Error::Invalid)?,
    };
    local
        .active_session(lock)
        .map_err(|_| Error::Denied)?
        .restore_sync_point(
            context,
            key.as_ref(),
            &bytes,
            &q.stamp.ok_or(Error::Storage)?,
        )
        .map_err(|e| match e {
            StoreError::StaleEntry => Error::Stale,
            StoreError::TooLarge => Error::Size,
            StoreError::Crypto => Error::Corrupt,
            _ => Error::Storage,
        })
}
