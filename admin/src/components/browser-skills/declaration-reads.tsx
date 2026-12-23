/**
 * What a browser Skill's declaration says about reading, as an owner / admin approves it: the addresses never read, those
 * read again after a write, the account's marker. One place for 「Skill の承認」's list and the members' requests.
 */
export function DeclarationReads({ neverRead, afterRead, accountMarker }: { neverRead: string[]; afterRead: string[]; accountMarker: string | null }) {
  return (
    <>
      {neverRead.length > 0 && (
        <p className="break-all text-small text-muted-foreground">{`読んではいけないアドレス：${neverRead.join('、')}`}</p>
      )}
      {afterRead.length > 0 && (
        <p className="break-all text-small text-muted-foreground">{`書いたあとに読み直すアドレス：${afterRead.join('、')}`}</p>
      )}
      {accountMarker && <p className="text-small text-muted-foreground">{`アカウントの目印：${accountMarker}`}</p>}
    </>
  )
}
