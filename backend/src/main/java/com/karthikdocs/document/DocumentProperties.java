package com.karthikdocs.document;

import java.time.Duration;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * app.documents.*
 *
 * @param maxContentBytes   largest draft accepted, as JSON bytes. Pictures are embedded
 *                          in drafts for now, so this is generous (default 20 MB).
 * @param checkpointInterval a save makes an automatic version snapshot when the newest
 *                          snapshot is at least this old (default 10 minutes); named
 *                          versions are always taken on request
 */
@ConfigurationProperties("app.documents")
public record DocumentProperties(
    @DefaultValue("20971520") long maxContentBytes,
    @DefaultValue("10m") Duration checkpointInterval) {}
